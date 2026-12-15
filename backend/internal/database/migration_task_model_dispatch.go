package database

import (
	"encoding/json"
	"errors"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"yingce/backend/internal/model"
)

func migrateTaskModelDispatch(tx *gorm.DB) error {
	if tx.Migrator().HasTable(&model.SystemSetting{}) {
		var setting model.SystemSetting
		row := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("key = ?", "runtime_policy").Limit(1).Find(&setting)
		if row.Error != nil {
			return row.Error
		}
		if row.RowsAffected != 0 {
			var policy map[string]json.RawMessage
			if err := json.Unmarshal([]byte(setting.ValueJSON), &policy); err != nil {
				return err
			}
			var task map[string]json.RawMessage
			if raw := policy["task"]; raw != nil {
				if err := json.Unmarshal(raw, &task); err != nil {
					return err
				}
			}
			if limits, ok := task["imageUpscaleModelLimits"]; ok {
				if _, exists := task["modelConcurrencyLimits"]; exists {
					return errors.New("模型并发配置存在冲突，请核对任务策略")
				}
				task["modelConcurrencyLimits"] = limits
				delete(task, "imageUpscaleModelLimits")
				raw, err := json.Marshal(task)
				if err != nil {
					return err
				}
				policy["task"] = raw
				encoded, err := json.Marshal(policy)
				if err != nil {
					return err
				}
				if err := tx.Model(&setting).UpdateColumn("value_json", string(encoded)).Error; err != nil {
					return err
				}
			}
		}
	}
	if tx.Dialector.Name() != "postgres" {
		return nil
	}
	// 已经启动的旧进程不会再次检查 schema 版本。拒绝它领取新租约，保留已有租约的续期和终态写入。
	if err := tx.Exec(`CREATE FUNCTION guard_task_dispatch() RETURNS trigger
		LANGUAGE plpgsql AS $$
		BEGIN
			IF current_setting('yingce.task_dispatch', true) IS DISTINCT FROM 'v2' THEN
				RETURN NULL;
			END IF;
			RETURN NEW;
		END;
		$$`).Error; err != nil {
		return err
	}
	return tx.Exec(`CREATE TRIGGER guard_task_dispatch BEFORE UPDATE OF lease_owner ON tasks
		FOR EACH ROW WHEN (NEW.status = 'running' AND NEW.lease_owner <> ''
			AND OLD.lease_owner IS DISTINCT FROM NEW.lease_owner)
		EXECUTE FUNCTION guard_task_dispatch()`).Error
}
