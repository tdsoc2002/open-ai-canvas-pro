package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/protocol"
)

// 上游以 HTTP 200 返回明确的失败/取消终态时，任务、调用日志和账单必须得到同一个结论：
// 任务失败、计费根日志失败、预留积分退回，而不是停在待核对。
func TestProviderTerminalStatusReleasesBillingReservation(t *testing.T) {
	allowLoopbackProviderTest(t)
	tests := []struct {
		name          string
		mode          string
		taskType      string
		interfaceType string
		adapter       protocol.Adapter
		createBody    string
		pollBody      string
		wantStatus    protocol.Status
		wantErrorCode string
		wantLogError  string
	}{
		{
			// 官方 NewAPI 视频插件 + 中转站真实的失败响应：外层 code=success，终态只在 data.status。
			name: "official newapi plugin data.status FAILURE", mode: "video", taskType: "canvas_video", interfaceType: "newapi-channel-2",
			adapter:    loadOfficialProtocolAdapterForTest(t, "newapi-video-generations-v1.yingce-plugin"),
			createBody: `{"task_id":"provider-task-1","status":"queued"}`,
			pollBody:   `{"code":"success","message":"","data":{"task_id":"provider-task-1","action":"generate","status":"FAILURE","fail_reason":"内容审核未通过","progress":"100%"}}`,
			wantStatus: protocol.StatusFailed, wantErrorCode: "task_failed", wantLogError: "内容审核未通过",
		},
		{
			// 终态只在 manifest 声明的 output.task_status 里，调用日志侧的通用字段识别看不到它。
			name: "manifest-only cancelled status", mode: "image", taskType: "canvas_image", interfaceType: "test-terminal-image",
			adapter:    terminalStatusTestAdapter(t, "test-terminal-image", "image"),
			createBody: `{"output":{"task_id":"provider-task-1","task_status":"PENDING"}}`,
			pollBody:   `{"request_id":"req-1","output":{"task_id":"provider-task-1","task_status":"CANCELED","message":"任务已被上游取消"}}`,
			wantStatus: protocol.StatusCancelled, wantErrorCode: "task_cancelled", wantLogError: "任务已被上游取消",
		},
		{
			// 音频轮询日志不合并进 create 根日志；失败原因里的 timeout 是上游自述，不能触发待核对。
			name: "audio failure reason mentions timeout", mode: "audio", taskType: "canvas_audio", interfaceType: "test-terminal-audio",
			adapter:    terminalStatusTestAdapter(t, "test-terminal-audio", "audio"),
			createBody: `{"output":{"task_id":"provider-task-1","task_status":"PENDING"}}`,
			pollBody:   `{"output":{"task_id":"provider-task-1","task_status":"FAILED","message":"upstream generation timeout"}}`,
			wantStatus: protocol.StatusFailed, wantErrorCode: "task_failed", wantLogError: "upstream generation timeout",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			// 真实上游请求要经过渠道熔断和并发槽位，单进程测试使用本地协调器。
			t.Setenv("REDIS_URL", "")
			coordinator, err := platform.NewCoordinator("sqlite")
			if err != nil {
				t.Fatal(err)
			}
			s.coordinator = coordinator
			s.platform = platform.New(s.repo, s.coordinator, platformHost{svc: s})
			creates, polls := 0, 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch {
				case r.Method == http.MethodPost:
					creates++
					_, _ = w.Write([]byte(tt.createBody))
				case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/provider-task-1"):
					polls++
					_, _ = w.Write([]byte(tt.pollBody))
				default:
					http.NotFound(w, r)
				}
			}))
			defer server.Close()

			input := canvasGenerationInput{Mode: tt.mode, Prompt: "test", Config: providerConfig{BaseURL: server.URL, APIKey: "test-key", Model: "test-model", InterfaceType: tt.interfaceType}}
			encoded, err := json.Marshal(input)
			if err != nil {
				t.Fatal(err)
			}
			expires := time.Now().Add(time.Hour)
			task := &model.Task{ID: newID(), UserID: "billing-user", Type: tt.taskType, Status: model.TaskStatusRunning, InputJSON: string(encoded), LeaseOwner: "worker-a", LeaseExpiresAt: &expires, RouteRun: 1}
			order := model.BillingOrder{ID: newID(), UserID: task.UserID, TaskID: task.ID, IdempotencyKey: newID(), Status: model.BillingStatusRunning, AmountMicrocredits: 100, ReservedAmountMicrocredits: 100}
			task.BillingOrderID = order.ID
			for _, value := range []any{task, &order, &model.CreditAccount{UserID: task.UserID, AvailableMicrocredits: 900, ReservedMicrocredits: 100}} {
				if err := db.Create(value).Error; err != nil {
					t.Fatal(err)
				}
			}

			ctx := withProviderAnalytics(context.Background(), s, *task)
			result, runErr := runProtocolAdapterTaskWithPolicy(ctx, input, tt.adapter, fastVideoPollPolicy())
			var terminal providerTaskTerminalError
			if result != nil || !errors.As(runErr, &terminal) || terminal.Status != tt.wantStatus || terminal.TaskID != "provider-task-1" {
				t.Fatalf("result=%#v error=%v, want %s terminal error", result, runErr, tt.wantStatus)
			}
			if creates != 1 || polls != 1 {
				t.Fatalf("creates=%d polls=%d, want one create and one poll", creates, polls)
			}
			if err := s.terminalCoordinator().handleExecutionFailure(task, runErr, false, false); err == nil {
				t.Fatal("failure must stay visible to the worker")
			}

			var root model.ApiCallLog
			if err := db.First(&root, "task_id = ? AND request_kind = ? AND billable = ?", task.ID, "create", true).Error; err != nil {
				t.Fatal(err)
			}
			if root.Status != model.ApiCallStatusFailed || root.ErrorCode != tt.wantErrorCode || !strings.Contains(root.Error, tt.wantLogError) || root.ProviderStatus == "" {
				t.Fatalf("billable root log = status %q code %q error %q provider status %q, want failed %s with %q", root.Status, root.ErrorCode, root.Error, root.ProviderStatus, tt.wantErrorCode, tt.wantLogError)
			}
			var fallbackLogs int64
			if err := db.Model(&model.ApiCallLog{}).Where("task_id = ? AND method = ?", task.ID, "INTERNAL").Count(&fallbackLogs).Error; err != nil {
				t.Fatal(err)
			}
			if fallbackLogs != 0 {
				t.Fatalf("fallback logs = %d; the real provider log already records the failure", fallbackLogs)
			}
			stored, err := s.repo.Task(task.ID)
			if err != nil {
				t.Fatal(err)
			}
			gotOrder, err := s.repo.BillingOrder(order.ID)
			if err != nil {
				t.Fatal(err)
			}
			var account model.CreditAccount
			if err := db.First(&account, "user_id = ?", task.UserID).Error; err != nil {
				t.Fatal(err)
			}
			if stored.Status != model.TaskStatusFailed || gotOrder.Status != model.BillingStatusRefunded || account.AvailableMicrocredits != 1000 || account.ReservedMicrocredits != 0 {
				t.Fatalf("task=%s billing=%s available=%d reserved=%d, want failed task with refunded reservation", stored.Status, gotOrder.Status, account.AvailableMicrocredits, account.ReservedMicrocredits)
			}
		})
	}
}

func TestTextStreamFailureBilling(t *testing.T) {
	allowLoopbackProviderTest(t)
	const role = `data: {"id":"stream-1","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}` + "\n\n"
	const failure = `data: {"error":{"message":"Upstream service temporarily unavailable","type":"upstream_error"}}` + "\n\n"
	const terminal = `data: {"status":"failed","error":{"message":"failed","type":"upstream_error"}}` + "\n\n"
	registry := loadOfficialFallbackRegistry()
	for _, tc := range []struct {
		name, stream    string
		previousSuccess bool
		want            model.BillingStatus
	}{
		{"role only", role + failure, false, model.BillingStatusRefunded},
		{"explicit failed status", role + terminal + "data: [DONE]\n\n", false, model.BillingStatusRefunded},
		{"earlier successful call", role + terminal, true, model.BillingStatusUncertain},
		{"partial output", role + `data: {"choices":[{"delta":{"content":"partial"}}]}` + "\n\n" + terminal, false, model.BillingStatusUncertain},
		{"aggregate usage", role + `data: {"choices":[],"usage":{"total_tokens":8}}` + "\n\n" + terminal, false, model.BillingStatusUncertain},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			t.Setenv("REDIS_URL", "")
			coordinator, err := platform.NewCoordinator("sqlite")
			if err != nil {
				t.Fatal(err)
			}
			s.coordinator = coordinator
			s.platform = platform.New(s.repo, s.coordinator, platformHost{svc: s})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = w.Write([]byte(tc.stream))
			}))
			defer server.Close()
			input := canvasGenerationInput{Mode: "text", StreamText: true, Prompt: "test", Config: providerConfig{BaseURL: server.URL, APIKey: "test-key", Model: "test-model", InterfaceType: "chat-completion"}}
			encoded, err := json.Marshal(input)
			if err != nil {
				t.Fatal(err)
			}
			expires := time.Now().Add(time.Hour)
			task := &model.Task{ID: newID(), UserID: "billing-user", Type: "canvas_text", Status: model.TaskStatusRunning, InputJSON: string(encoded), LeaseOwner: "worker-a", LeaseExpiresAt: &expires, RouteRun: 1}
			order := model.BillingOrder{ID: newID(), UserID: task.UserID, TaskID: task.ID, IdempotencyKey: newID(), Status: model.BillingStatusRunning, BillingMode: "token", AmountMicrocredits: 3_400_000, ReservedAmountMicrocredits: 3_400_000}
			task.BillingOrderID = order.ID
			for _, value := range []any{task, &order, &model.CreditAccount{UserID: task.UserID, AvailableMicrocredits: 100, ReservedMicrocredits: order.ReservedAmountMicrocredits}} {
				if err := db.Create(value).Error; err != nil {
					t.Fatal(err)
				}
			}
			if tc.previousSuccess {
				if err := s.LogAPICall(model.ApiCallLog{UserID: task.UserID, TaskID: task.ID, BillingOrderID: order.ID, Source: "backend-task", Capability: "text", RequestKind: "create", Status: model.ApiCallStatusSucceeded, StatusCode: 200, Billable: true, ProviderRequestID: "previous"}); err != nil {
					t.Fatal(err)
				}
			}
			ctx := withProviderAnalytics(context.Background(), s, *task)
			result, runErr := runTextTask(withProtocolRegistry(ctx, registry), input)
			var payloadError providerPayloadError
			if result != nil || !errors.As(runErr, &payloadError) {
				t.Fatalf("expected the error event, got result=%v err=%v", result, runErr)
			}
			if err := s.refreshTaskProviderState(task); err != nil {
				t.Fatal(err)
			}
			attempt := &model.RouteAttempt{ID: newID(), TaskID: task.ID, RouteRun: 1, AttemptNumber: 1}
			s.finishTaskRouteAttempt(attempt, task, runErr)
			if task.ProviderRequestID != "stream-1" || attempt.DispatchState != "accepted" || attempt.Status != "failed" || attempt.FailureCode != "upstream_business_error" {
				t.Fatalf("missing terminal stream receipt: %#v", attempt)
			}
			if (tc.want == model.BillingStatusRefunded || tc.previousSuccess) && (task.NextPollAt != nil || task.PollStage != string(protocol.StatusFailed)) {
				t.Fatal("a terminal stream failure must not schedule provider polling")
			}
			if err := s.terminalCoordinator().handleExecutionFailure(task, runErr, false, false); !errors.Is(err, runErr) {
				t.Fatalf("expected the execution failure, got %v", err)
			}
			stored, err := s.repo.BillingOrder(order.ID)
			if err != nil {
				t.Fatal(err)
			}
			var account model.CreditAccount
			if err := db.First(&account, "user_id = ?", task.UserID).Error; err != nil {
				t.Fatal(err)
			}
			if task.Status != model.TaskStatusFailed || stored.Status != tc.want {
				t.Fatalf("task=%s order=%s, want failed task and order=%s", task.Status, stored.Status, tc.want)
			}
			if tc.want == model.BillingStatusUncertain {
				if tc.previousSuccess && stored.ProviderRequestID != "previous" {
					t.Fatal("a failed stream replaced the earlier billable request ID")
				}
				if stored.RefundedAmountMicrocredits != 0 || account.ReservedMicrocredits != order.ReservedAmountMicrocredits || account.AvailableMicrocredits != 100 {
					t.Fatalf("uncertain call released funds: refunded=%d reserved=%d available=%d", stored.RefundedAmountMicrocredits, account.ReservedMicrocredits, account.AvailableMicrocredits)
				}
				if !errors.Is(s.taskBilling().CheckRetryEligibility(order.ID), errTaskBillingReview) {
					t.Fatal("uncertain order must block a second submission")
				}
				return
			}
			var calls []model.ApiCallLog
			if err := db.Where("task_id = ?", task.ID).Find(&calls).Error; err != nil {
				t.Fatal(err)
			}
			if len(calls) != 1 || !calls[0].Billable || calls[0].Status != model.ApiCallStatusFailed || calls[0].StatusCode != 200 || calls[0].ProviderRequestID != "stream-1" || calls[0].ErrorCode != "upstream_error" {
				t.Fatalf("expected one failed upstream call, got %#v", calls)
			}
			if stored.RefundedAmountMicrocredits != 3_400_000 || account.ReservedMicrocredits != 0 || account.AvailableMicrocredits != 3_400_100 {
				t.Fatalf("task=%s order=%s refunded=%d reserved=%d available=%d", task.Status, stored.Status, stored.RefundedAmountMicrocredits, account.ReservedMicrocredits, account.AvailableMicrocredits)
			}
		})
	}
}

func TestTextStreamFailurePreservesUncertainBilling(t *testing.T) {
	const failure = `data: {"error":{"message":"failed","type":"upstream_error"}}` + "\n\n"
	const terminal = `data: {"status":"failed","error":{"message":"failed","type":"upstream_error"}}` + "\n\n"
	for name, data := range map[string]string{
		"failed_after_output":    `data: {"choices":[{"delta":{"content":"text"}}]}` + "\n\n" + terminal,
		"failed_after_usage":     `data: {"choices":[],"usage":{"completion_tokens":2}}` + "\n\n" + terminal,
		"failed_after_malformed": "data: {broken\n\n" + terminal,
		"invalid_role":           `data: {"choices":[{"delta":{"role":{"unexpected":1}}}]}` + "\n\n" + failure,
		"aggregate_usage":        `data: {"choices":[{"delta":{"role":"assistant"}}],"usage":{"total_tokens":8}}` + "\n\n" + failure,
		"aggregate_on_error":     `data: {"usage":{"total_tokens":8},"error":{"message":"failed"}}` + "\n\n",
		"responses_partial":      "event: response.output_text.delta\n" + `data: {"delta":"text"}` + "\n\nevent: response.failed\n" + `data: {"type":"response.failed","response":{"status":"failed","error":{"message":"failed"}}}` + "\n\n",
		"responses_final_output": `data: {"type":"response.failed","response":{"status":"failed","output":[{"type":"message","content":[{"type":"output_text","text":"partial"}]}],"error":{"message":"failed"}}}` + "\n\n",
		"partial":                `data: {"choices":[{"delta":{"content":"first"}}]}` + "\n\n" + failure,
		"reasoning":              `data: {"choices":[{"delta":{"reasoning_content":"first"}}]}` + "\n\n" + failure,
		"tool":                   `data: {"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}` + "\n\n" + failure,
		"usage":                  `data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":8}}` + "\n\n" + failure,
		"undecoded":              "data: {broken\n\n" + failure,
		"disconnect":             `data: {"choices":[{"delta":{"role":"assistant"}}]}` + "\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			log := model.ApiCallLog{Source: "backend-task", Capability: "text", RequestKind: "create", Status: model.ApiCallStatusSucceeded, StatusCode: 200, Billable: true}
			(&Service{}).EnrichAPICallLog(&log, []byte(data))
			if log.Status != model.ApiCallStatusSucceeded {
				t.Fatal("lost evidence of a potentially billable call")
			}
		})
	}
}

func TestTextStreamFailureRedactsSensitivePayload(t *testing.T) {
	const body = `data: {"id":"stream-1","choices":[{"delta":{"role":"assistant"}}]}

data: {"error":{"message":"invalid api_key=private-value at https://host.invalid?token=private-value","type":"upstream_error"}}

`
	log := model.ApiCallLog{Source: "backend-task", Capability: "text", RequestKind: "create", Status: model.ApiCallStatusSucceeded, StatusCode: 200, Billable: true, ResponseBody: SanitizeAPICallPayload([]byte(body), "")}
	(&Service{}).EnrichAPICallLog(&log, []byte(body))
	if log.Status != model.ApiCallStatusFailed || log.ErrorCode != "upstream_error" || log.Error == "" || log.ProviderRequestID != "stream-1" {
		t.Fatal("missing stream failure summary or receipt")
	}
	if strings.Contains(log.Error, "private-value") || strings.Contains(log.ResponseBody, "private-value") {
		t.Fatal("credentials from the stream error escaped into the provider log")
	}
	log = model.ApiCallLog{Source: "backend-task", Capability: "text", RequestKind: "create", Status: model.ApiCallStatusFailed, StatusCode: 200, ErrorCode: "upstream_timeout", Error: "timeout", ResponseBody: SanitizeAPICallPayload([]byte(body), "")}
	(&Service{}).EnrichAPICallLog(&log, []byte(body))
	if log.ErrorCode != "upstream_timeout" || log.Error != "timeout" || strings.Contains(log.ResponseBody, "private-value") {
		t.Fatal("stream error replaced the transport error or exposed credentials")
	}
	for _, raw := range []string{
		`data: {"error":{"message":"invalid api_key=private-value`,
		`data: {"error":{"code":"https://host.invalid?token=private-value","message":"failed"}}` + "\n\n",
	} {
		record := model.ApiCallLog{Source: "backend-task", Capability: "text", RequestKind: "create", Status: model.ApiCallStatusSucceeded, StatusCode: 200, ResponseBody: SanitizeAPICallPayload([]byte(raw), "")}
		(&Service{}).EnrichAPICallLog(&record, []byte(raw))
		if strings.Contains(record.ResponseBody+record.Error+record.ErrorCode, "private-value") {
			t.Error("stream error fields must not expose credentials")
		}
	}
}

func TestTextHTTPRejectionDoesNotAcceptTraceID(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := model.Task{ID: newID(), UserID: "billing-user", Type: "canvas_text", Status: model.TaskStatusRunning, RouteRun: 1}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequestWithContext(withProviderAnalytics(context.Background(), s, task), http.MethodPost, "https://host.invalid/v1/chat/completions", nil)
	if err != nil {
		t.Fatal(err)
	}
	upstream := providerHTTPError{StatusCode: http.StatusTooManyRequests, Body: `{"request_id":"request-trace","status":"failed","error":{"message":"rate limited"}}`}
	recordProviderRequest(req, time.Now(), upstream.StatusCode, []byte(upstream.Body), upstream)
	if err := s.refreshTaskProviderState(&task); err != nil {
		t.Fatal(err)
	}
	attempt := &model.RouteAttempt{ID: newID(), TaskID: task.ID, RouteRun: 1, AttemptNumber: 1}
	s.finishTaskRouteAttempt(attempt, &task, upstream)
	if task.ProviderRequestID != "" || attempt.DispatchState != "rejected_no_job" || attempt.FailureCode != "upstream_429" {
		t.Fatalf("HTTP rejection blocked safe failover: %+v", attempt)
	}
	var call model.ApiCallLog
	if err := db.First(&call, "task_id = ?", task.ID).Error; err != nil {
		t.Fatal(err)
	}
	if call.ProviderRequestID != "request-trace" || call.Status != model.ApiCallStatusFailed {
		t.Fatal("lost failed request trace in the audit log")
	}
}

func TestTaskRouteSuccessClearsPendingPollFailure(t *testing.T) {
	s, _ := newMediaRecoveryTestService(t)
	task := &model.Task{ID: newID(), Type: "canvas_video", ProviderRequestID: "video-1"}
	attempt := &model.RouteAttempt{ID: newID(), TaskID: task.ID, RouteRun: 1, AttemptNumber: 1}
	s.finishTaskRouteAttempt(attempt, task, providerStatePendingError{TaskID: task.ProviderRequestID, Detached: true})
	s.finishTaskRouteAttempt(attempt, task, nil)
	rows, err := s.repo.RouteAttempts(task.ID, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Status != "succeeded" || rows[0].DispatchState != "accepted" || rows[0].FailureCode != "" || rows[0].FailureMessage != "" {
		t.Fatalf("unexpected final route: %#v", rows)
	}
}

func TestEnrichAPICallLogUsesSharedTerminalStatusVocabulary(t *testing.T) {
	for _, status := range []string{"FAILURE", "failed", "error", "expired", "canceled", "cancelled", "aborted", "TASK_STATUS_FAILED"} {
		t.Run(status, func(t *testing.T) {
			log := model.ApiCallLog{Capability: "video", RequestKind: "poll", Status: model.ApiCallStatusSucceeded, StatusCode: http.StatusOK}
			(&Service{}).EnrichAPICallLog(&log, []byte(`{"code":"success","message":"","data":{"task_id":"provider-task-1","status":"`+status+`","fail_reason":"上游失败"}}`))
			// 外层 code=success 是信封成功码，不能被记成失败日志的错误码。
			if log.Status != model.ApiCallStatusFailed || log.Error != "上游失败" || log.ErrorCode != "" {
				t.Fatalf("status %q produced log status %q code %q error %q, want failed with upstream reason", status, log.Status, log.ErrorCode, log.Error)
			}
		})
	}
	log := model.ApiCallLog{Capability: "video", RequestKind: "poll", Status: model.ApiCallStatusSucceeded, StatusCode: http.StatusOK}
	(&Service{}).EnrichAPICallLog(&log, []byte(`{"code":"success","data":{"task_id":"provider-task-1","status":"IN_PROGRESS"}}`))
	if log.Status != model.ApiCallStatusSucceeded {
		t.Fatalf("in-progress poll marked %q", log.Status)
	}
}

func TestProviderBusinessFailureAcceptsVolcengineVisualSuccessEnvelope(t *testing.T) {
	for _, test := range []struct {
		body       string
		wantFailed bool
	}{
		{body: `{"code":10000,"data":{"task_id":"jimeng-1"},"message":"Success","status":10000}`},
		{body: `{"code":50411,"data":null,"message":"Pre Img Risk Not Pass","status":50411}`, wantFailed: true},
		// 只有火山视觉的成功信封放行 10000；其他协议里的 10000 仍是业务错误。
		{body: `{"code":10000,"message":"upgrade websocket failed"}`, wantFailed: true},
	} {
		code, message, failed := providerResponseBusinessFailure([]byte(test.body))
		if failed != test.wantFailed {
			t.Fatalf("%s: failed=%v code=%q message=%q, want failed=%v", test.body, failed, code, message, test.wantFailed)
		}
	}
}

func loadOfficialProtocolAdapterForTest(t *testing.T, packageName string) protocol.Adapter {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", packageName))
	if err != nil {
		t.Fatal(err)
	}
	pkg, err := protocol.ParsePluginPackage(data)
	if err != nil {
		t.Fatal(err)
	}
	adapters, err := protocol.LoadInstalledProviders(pkg.ManifestRaw, nil)
	if err != nil || len(adapters) != 1 {
		t.Fatalf("load %s: count=%d error=%v", packageName, len(adapters), err)
	}
	return adapters[0]
}

func terminalStatusTestAdapter(t *testing.T, id, capability string) protocol.Adapter {
	t.Helper()
	adapter, err := protocol.LoadManifest([]byte(`{
		"apiVersion":"yingce.plugin/v1",
		"id":"` + id + `","version":"1.0.0","name":"Terminal Status Test","author":"Test","documentation":"# Test",
		"contributes":{"providers":[{"id":"` + id + `","label":"Terminal Status Test","capabilities":["` + capability + `"],"scopes":["canvas"],"create":{"method":"POST","path":"/tasks","fields":{"model":"request.model"}},"poll":{"method":"GET","path":"/tasks/{{taskId}}"},"response":{"taskIdPaths":["output.task_id"],"statusPaths":["output.task_status"],"messagePaths":["output.message"],"resultPaths":["output.url"],"resultKind":"` + capability + `"}}]}
	}`))
	if err != nil {
		t.Fatal(err)
	}
	return adapter
}
