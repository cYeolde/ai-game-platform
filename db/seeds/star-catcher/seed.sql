WITH author AS (
    INSERT INTO users (id, email, display_name)
    VALUES ('30000000-0000-4000-8000-000000000001', 'arcade@example.invalid', '街机工坊')
    ON CONFLICT (id) DO NOTHING
), game AS (
    INSERT INTO games (id, author_id, slug)
    VALUES ($1, '30000000-0000-4000-8000-000000000001', 'star-catcher')
    ON CONFLICT (id) DO NOTHING
)
INSERT INTO game_versions (id, game_id, source, status, title, description, instructions, tags, cover_key, manifest_key)
VALUES ($2, $1, 'seed', 'ready', $3, '驾驶收集器穿过夜空，接住坠落的星星。漏掉三颗星星，挑战就会结束。', $4, ARRAY['接物', '键盘 / 触屏'], $5, $6)
ON CONFLICT (id) DO NOTHING;
