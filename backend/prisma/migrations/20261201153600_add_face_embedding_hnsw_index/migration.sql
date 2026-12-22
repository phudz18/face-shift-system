-- CreateIndex: HNSW cosine index for fast pgvector face similarity search
CREATE INDEX IF NOT EXISTS "face_embedding_samples_descriptor_hnsw_idx"
ON "face_embedding_samples"
USING hnsw ("descriptor" vector_cosine_ops);
