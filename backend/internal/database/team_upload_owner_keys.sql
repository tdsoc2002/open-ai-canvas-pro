-- 团队空间归属键为 t: 加团队 ID。普通和分片上传共用每日额度，上传后按同一归属保存资源和素材。
DO $migration$
DECLARE
    target_table text;
    owner_width integer;
BEGIN
    SET LOCAL lock_timeout = '2s';
    FOREACH target_table IN ARRAY ARRAY['user_daily_upload_usages', 'resources', 'assets']
    LOOP
        SELECT character_maximum_length INTO STRICT owner_width
        FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = target_table AND column_name = 'user_id';

        IF owner_width < 64 THEN
            EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN user_id TYPE varchar(64)', current_schema(), target_table);
        END IF;
    END LOOP;
END;
$migration$;
