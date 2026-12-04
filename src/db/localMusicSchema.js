function uploadedMusicTable(tableName) {
  return `CREATE TABLE IF NOT EXISTS ${tableName} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT,
    original_filename TEXT NOT NULL,
    stored_filename TEXT NOT NULL UNIQUE,
    file_path TEXT NOT NULL,
    cover_filename TEXT,
    cover_path TEXT,
    cover_mime_type TEXT,
    mime_type TEXT NOT NULL,
    file_size INTEGER NOT NULL CHECK (file_size >= 0),
    duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
    uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    download_count INTEGER NOT NULL DEFAULT 0 CHECK (download_count >= 0),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`;
}

const uploadedMusicIndexes = `
  CREATE INDEX IF NOT EXISTS index_uploaded_music_uploader ON uploaded_music(uploader_id);
  CREATE INDEX IF NOT EXISTS index_uploaded_music_created_at ON uploaded_music(created_at DESC, id DESC);
`;

function migrateUploadedMusicOwnership(db) {
  if (
    !db.pragma('table_info(uploaded_music)').find((column) => column.name === 'uploader_id')
      ?.notnull
  )
    return;

  const foreignKeys = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      const sequence = db
        .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'uploaded_music'")
        .get();
      db.exec(`${uploadedMusicTable('uploaded_music_new')}
        INSERT INTO uploaded_music_new (
          id, title, artist, album, original_filename, stored_filename, file_path, cover_filename,
          cover_path, cover_mime_type, mime_type, file_size, duration_ms, uploader_id, download_count, created_at
        ) SELECT id, title, artist, album, original_filename, stored_filename, file_path, cover_filename,
          cover_path, cover_mime_type, mime_type, file_size, duration_ms, uploader_id, download_count, created_at
          FROM uploaded_music;
        DROP TABLE uploaded_music;
        ALTER TABLE uploaded_music_new RENAME TO uploaded_music;
        ${uploadedMusicIndexes}
      `);
      if (sequence) {
        // 被删除曲目的 ID 也不重用，避免旧歌单引用指向日后上传的其他歌曲。
        db.prepare("DELETE FROM sqlite_sequence WHERE name = 'uploaded_music'").run();
        db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('uploaded_music', ?)").run(
          sequence.seq,
        );
      }
      for (const table of ['uploaded_music', 'download_logs']) {
        if (db.pragma(`foreign_key_check(${table})`).length)
          throw new Error('音乐所有权迁移后外键无效');
      }
    }).immediate();
  } finally {
    db.pragma(`foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
  }
}

module.exports = { uploadedMusicTable, uploadedMusicIndexes, migrateUploadedMusicOwnership };
