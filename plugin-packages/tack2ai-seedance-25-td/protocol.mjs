// TD video contract. The host supplies the public draft ID after checking ownership and route.
export function tdSeedance25Spec({ ref, omit, coalesce, map, filter, eq, gt, gte, lte, and, len, lower, trim, toInt, conditional, sorted, videoParams, bearer, jsonCreate }) {
  const id = "tack2ai-seedance-25-td";
  const model = "doubao-seedance-2-5-260628";
  const resolutions = ["480p", "720p", "1080p", "4k"];
  const draft = { resolution: "480p", finalResolutions: ["1080p", "4k"], referenceOnly: true };
  const request = (key) => ref("request." + key);
  const option = (key) => request("providerOptions." + id + "." + key);
  const param = (key) => option("parameters." + key);
  const oneOf = (value, values) => ({ $in: [value, values] });
  const or = (...values) => ({ $or: values });
  const not = (value) => ({ $not: value });
  const choose = (cases, fallback) => ({ $switch: { cases, default: fallback } });
  const creating = eq(request("videoDraft.create"), true);
  const taskId = request("videoDraft.taskId");
  const finalizing = gt(len(taskId), 0);
  const quality = lower(request("output.resolution"));
  const resolution = conditional(eq(quality, "2160p"), "4k", quality);
  const duration = coalesce(request("output.duration"), conditional(eq(trim(request("extra.videoSeconds")), "-1"), -1));
  const operation = request("operation");
  const generateAudio = coalesce(request("output.generateAudio"), request("generateAudio"));
  const watermark = coalesce(request("output.watermark"), request("watermark"));
  const operationTaskType = choose([
    { when: eq(operation, "extend"), then: "extend" },
    { when: oneOf(operation, ["inpaint", "replace_element", "camera_motion", "style_transfer"]), then: "edit" },
  ], null);
  const taskType = coalesce(param("omni_reference_task_type"), operationTaskType);

  const media = ref("bindings.media");
  const mode = ref("bindings.mode");
  const role = ref("item.role");
  const kind = ref("item.kind");
  const count = (where) => len(filter(media, "item", where));
  const first = count(eq(role, "first_frame"));
  const last = count(eq(role, "last_frame"));
  const singleImage = and(eq(len(media), 1), eq(count(eq(kind, "image")), 1));
  const frames = oneOf(mode, ["image_to_video", "first_last_frame"]);
  const typedMedia = { $concatArrays: ["image", "video", "audio"].map((kind) =>
    map(request(kind + "s"), "item", { $merge: [ref("item"), { kind }] })
  ) };
  const requestBindings = [
    { name: "media", value: sorted(coalesce(typedMedia, request("inputs"))) },
    { name: "mode", value: coalesce(option("mode"), choose([
      { when: gt(last, 0), then: "first_last_frame" },
      { when: eq(len(media), 0), then: "text_to_video" },
      { when: or(eq(operation, "reference_to_video"), eq(taskType, "reference")), then: "multi_ref" },
      { when: singleImage, then: "image_to_video" },
    ], "multi_ref")) },
  ];
  const modeMatchesMedia = choose([
    { when: eq(mode, "text_to_video"), then: eq(len(media), 0) },
    { when: eq(mode, "image_to_video"), then: and(singleImage, eq(last, 0)) },
    { when: eq(mode, "first_last_frame"), then: and(eq(len(media), 2), eq(first, 1), eq(last, 1)) },
    { when: eq(mode, "multi_ref"), then: and(gt(len(media), 0), eq(first, 0), eq(last, 0)) },
  ], false);
  const validRole = choose([
    { when: eq(kind, "image"), then: oneOf(role, ["", "reference_image", "subject_reference", "style_reference", "edit_source", "first_frame", "last_frame"]) },
    { when: eq(kind, "video"), then: oneOf(role, ["", "reference_video", "edit_source"]) },
    { when: eq(kind, "audio"), then: oneOf(role, ["", "reference_audio", "reference_voice"]) },
  ], false);
  const input = omit(conditional(gt(len(media), 0), { media: map(media, "item", {
    type: choose([
      { when: eq(mode, "first_last_frame"), then: role },
      { when: eq(kind, "video"), then: "reference_video" },
      { when: eq(kind, "audio"), then: "reference_audio" },
    ], "reference_image"),
    url: ref("item.value"),
  }) }));

  // Only explicitly chosen output controls may accompany a draft_task_id.
  const outputFields = ["return_last_frame", "output_format", "watermark", "service_tier", "execution_expires_after", "priority"];
  const fields = (keys) => Object.fromEntries(keys.map((key) => [key, param(key)]));
  const outputParams = fields(outputFields);
  const createParams = fields([...outputFields, "generate_audio", "omni_reference_task_type", "tools", "draft"]);
  const checked = (assert, message) => ({ assert, message });
  const onCreate = (assert, message) => checked(or(finalizing, assert), message);
  const optional = (key, test, message) => checked(or(eq(param(key), null), test), message);
  const bounded = (value, min, max) => and(eq(toInt(value), value), gte(value, min), lte(value, max));
  const validations = [
    checked(eq(request("model"), model), "当前协议只接入源点动力 Seedance 2.5"),
    checked(or(not(creating), and(not(finalizing), eq(resolution, draft.resolution))), "生成样片必须使用 480p"),
    checked(or(not(finalizing), oneOf(resolution, draft.finalResolutions)), "样片成片必须使用 1080p 或 4K"),
    checked(or(eq(option("parameters"), null), eq(option("parameters"), conditional(finalizing, outputParams, createParams))), "当前阶段包含不支持的 TD 参数"),
    optional("draft", eq(param("draft"), creating), "样片参数必须与画布任务一致"),
    optional("watermark", conditional(finalizing, oneOf(param("watermark"), [true, false]), eq(param("watermark"), watermark)), "水印须为布尔值，生成时须与画布设置一致"),
    optional("return_last_frame", oneOf(param("return_last_frame"), [true, false]), "返回尾帧必须为布尔值"),
    optional("generate_audio", eq(param("generate_audio"), generateAudio), "生成声音须与计费时的画布设置一致"),
    optional("service_tier", eq(param("service_tier"), "default"), "Seedance 2.5 仅支持在线推理"),
    optional("output_format", oneOf(param("output_format"), ["mp4", "mov"]), "输出格式必须为 mp4 或 mov"),
    optional("priority", bounded(param("priority"), 0, 9), "优先级须为 0 至 9 的整数"),
    optional("execution_expires_after", bounded(param("execution_expires_after"), 3600, 259200), "任务超时须为 3600 至 259200 秒的整数"),
    optional("tools", eq(param("tools"), [{ type: "web_search" }]), "仅支持 web_search 工具"),
    onCreate(or(eq(resolution, ""), oneOf(resolution, resolutions)), "视频分辨率必须为 480p、720p、1080p 或 4K"),
    onCreate(or(eq(duration, null), eq(duration, -1), bounded(duration, 4, 30)), "视频时长须为 4 至 30 秒或 -1"),
    onCreate(or(gt(len(trim(request("prompt"))), 0), gt(len(media), 0)), "请填写提示词或提供参考素材"),
    onCreate(eq(count(not(validRole)), 0), "不支持的参考素材类型或角色"),
    onCreate(eq(count(eq(len(trim(ref("item.value"))), 0)), 0), "视频参考素材缺少可访问地址"),
    onCreate(modeMatchesMedia, "参考素材与视频模式不匹配，首尾帧须各一张且不能混用普通参考素材"),
    onCreate(or(eq(operationTaskType, null), eq(taskType, operationTaskType)), "参考任务类型与画布编辑操作不一致"),
    onCreate(or(eq(taskType, null), eq(taskType, "auto"), and(eq(mode, "multi_ref"), oneOf(taskType, ["reference", "edit", "extend"]))), "当前模式不支持该全能参考任务类型"),
    onCreate(or(not(oneOf(taskType, ["edit", "extend"])), gt(count(eq(kind, "video")), 0)), "视频编辑和延长需要参考视频"),
    onCreate(or(not(eq(taskType, "edit")), eq(duration, -1)), "视频编辑须使用自动时长"),
  ];

  const headers = {
    "X-TD-Contract": "td.video.v1",
    "Idempotency-Key": omit(request("extra.idempotencyKey")),
    "X-Canvas-Task-ID": omit(request("extra.idempotencyKey")),
  };
  const post = (body) => jsonCreate("/v1/videos", body, { headers });
  return {
    id, providerId: id, version: "2.1.1", name: "源点动力 TD · Seedance 2.5", vendor: "源点动力插件作者",
    capability: "video", baseUrl: "https://ai.tack2ai.cn", auth: bearer, scopes: ["admin.system-channel", "canvas"],
    description: "通过 td.video.v1 生成视频，支持 480p 样片和 1080p、4K 成片。",
    readmeIntro: "使用 TD 视频接口调用 Seedance 2.5 标准版。样片固定 480p。成片使用原样片的公共任务 ID，按选择的 1080p 或 4K 单独计费。请先核对 TD 已发布的模型能力以及画布的分辨率和售价。",
    notes: "仅适用于 " + model + "。普通生成支持 480p、720p、1080p、4k。画布预设为 4 至 30 秒，TD 协议的编辑请求使用自动时长 -1。扩展字段写入 providerOptions." + id + ".parameters。生成时声音和水印须与画布设置一致。生成样片由宿主设置 videoDraft.create。转成片时只可指定 " + outputFields.join("、") + "，不重复发送原提示词、素材、时长、比例、声音、任务类型或工具。服务等级仅支持 default，联网搜索仅在普通生成或样片显式请求 tools=[{\"type\":\"web_search\"}] 时启用。实际可选字段以 TD 对该模型开放的参数为准。",
    requiresPublicMediaUrls: true, detachedPolling: true, requestBindings, validations,
    documentedOptions: [option("parameters"), createParams],
    videoDrafts: { [model]: draft },
    params: videoParams.map((row) => row[0] === "prompt" ? ["prompt", "string", false, "prompt", "提示词和参考素材至少提供一项，样片转成片时不传。"] : row),
    create: post({
      model: request("model"), mode, prompt: omit(request("prompt")), input, duration: omit(duration), resolution: omit(resolution),
      ratio: omit(conditional(or(frames, oneOf(taskType, ["edit", "extend"])), "adaptive", request("output.aspectRatio"))),
      parameters: {
        ...createParams, draft: conditional(creating, true, param("draft")),
        generate_audio: generateAudio, watermark,
        omni_reference_task_type: taskType,
      },
    }),
    finalizeDraft: post({ model: request("model"), draft_task_id: taskId, resolution, parameters: omit(outputParams) }),
    poll: { method: "GET", path: "/v1/videos/{{taskId}}" },
    result: { method: "GET", path: "/v1/videos/{{taskId}}/content", headers: { Accept: "video/mp4, video/quicktime" } },
    response: {
      taskId: coalesce(ref("response.id"), ref("response.task_id"), ref("taskId")),
      status: coalesce(ref("response.status"), "pending"),
      videos: coalesce(ref("response.metadata.url"), ref("response.video_url"), ref("response.url")),
      images: conditional(eq(lower(ref("response.status")), "completed"), ref("response.metadata.last_frame_url")),
      usage: ref("response.usage"), resultEphemeral: true,
      errorPaths: ["error", "code"], messagePaths: ["error.message", "error", "message", "fail_reason"],
    },
  };
}
