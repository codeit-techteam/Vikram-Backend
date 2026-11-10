-- Spoken synonyms for voice search. Rows are seeded by VoiceSearchService
-- from the built-in alias list the first time voice search runs, and can be
-- extended in this table without an app release.

CREATE TABLE "category_aliases" (
    "id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "alias" VARCHAR(160) NOT NULL,
    "locale" VARCHAR(10) NOT NULL DEFAULT 'en',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "category_aliases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "category_aliases_category_id_alias_key" ON "category_aliases"("category_id", "alias");

CREATE INDEX "category_aliases_alias_idx" ON "category_aliases"("alias");

ALTER TABLE "category_aliases" ADD CONSTRAINT "category_aliases_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
