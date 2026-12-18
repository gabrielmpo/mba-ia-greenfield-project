import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideos1781800000000 implements MigrationInterface {
  name = 'CreateVideos1781800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "videos" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "public_id" character varying(21) NOT NULL, "title" character varying(255) NOT NULL, "channel_id" uuid NOT NULL, "status" character varying NOT NULL DEFAULT 'draft', "original_key" character varying NOT NULL, "thumbnail_key" character varying, "upload_id" character varying, "file_name" character varying(255) NOT NULL, "content_type" character varying NOT NULL, "byte_size" bigint NOT NULL, "duration_seconds" double precision, "metadata" jsonb, "failure_reason" text, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_videos_public_id" UNIQUE ("public_id"), CONSTRAINT "CHK_videos_status" CHECK (status IN ('draft', 'processing', 'ready', 'error')), CONSTRAINT "PK_videos" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_channel_id" ON "videos" ("channel_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "FK_videos_channel" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "FK_videos_channel"`,
    );
    await queryRunner.query(`DROP INDEX "IDX_videos_channel_id"`);
    await queryRunner.query(`DROP TABLE "videos"`);
  }
}
