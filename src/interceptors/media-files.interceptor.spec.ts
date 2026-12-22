import "reflect-metadata";
import {
  BadRequestException,
  Body,
  Controller,
  INestApplication,
  Module,
  Post,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { MulterModule } from "@nestjs/platform-express";
import { mkdtemp, readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { diskStorage } from "multer";
import request from "supertest";
import {
  MAX_MEDIA_FILES_PER_FIELD,
  MediaFilesInterceptor,
} from "./media-files.interceptor";

@Controller("media")
class UploadController {
  @Post("upload")
  @UseInterceptors(
    MediaFilesInterceptor([
      { name: "files", maxCount: MAX_MEDIA_FILES_PER_FIELD },
    ]),
  )
  upload(@UploadedFiles() files: Express.Multer.File[], @Body() body: any) {
    if (body.fail)
      throw new BadRequestException("Downstream validation failed");
    return {
      flat: Array.isArray(files),
      names: (files ?? []).map((file) => file.originalname),
    };
  }
}

describe("Media upload admission and cleanup", () => {
  let app: INestApplication;
  let directory: string;
  let handleFile: jest.Mock;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "solid-upload-admission-"));
    const storage = diskStorage({ destination: directory });
    handleFile = jest.fn(storage._handleFile.bind(storage));
    storage._handleFile = handleFile;

    @Module({
      imports: [MulterModule.register({ storage, limits: { fileSize: 32 } })],
      controllers: [UploadController],
    })
    class TestModule {}

    app = await NestFactory.create(TestModule, { logger: false });
    await app.init();
  });

  beforeEach(() => handleFile.mockClear());
  afterEach(async () => expect(await readdir(directory)).toEqual([]));
  afterAll(async () => {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("rejects unexpected fields before invoking disk storage", async () => {
    await request(app.getHttpServer())
      .post("/media/upload")
      .attach("extra", Buffer.from("fixture"), "blocked.php")
      .expect(400);
    expect(handleFile).not.toHaveBeenCalled();
  });

  it("cleans an earlier accepted file when a later field is unexpected", async () => {
    await request(app.getHttpServer())
      .post("/media/upload")
      .attach("files", Buffer.from("fixture"), "valid.png")
      .attach("extra", Buffer.from("fixture"), "blocked.php")
      .expect(400);
    expect(handleFile).toHaveBeenCalledTimes(1);
  });

  it("preserves flat arrays and cleans successful requests", async () => {
    const response = await request(app.getHttpServer())
      .post("/media/upload")
      .attach("files", Buffer.from("a"), "a.png")
      .attach("files", Buffer.from("b"), "b.png")
      .expect(201);
    expect(response.body).toEqual({ flat: true, names: ["a.png", "b.png"] });
  });

  it("enforces the file count limit and cleans earlier files", async () => {
    let upload = request(app.getHttpServer()).post("/media/upload");
    for (let i = 0; i <= MAX_MEDIA_FILES_PER_FIELD; i++) {
      upload = upload.attach("files", Buffer.from("x"), `${i}.png`);
    }
    await upload.expect(400);
    expect(handleFile).toHaveBeenCalledTimes(MAX_MEDIA_FILES_PER_FIELD);
  });

  it("cleans files after downstream validation rejects the request", async () => {
    await request(app.getHttpServer())
      .post("/media/upload")
      .field("fail", "yes")
      .attach("files", Buffer.from("fixture"), "x.png")
      .expect(400);
    expect(handleFile).toHaveBeenCalledTimes(1);
  });

  it("preserves shared Multer size limits", async () => {
    await request(app.getHttpServer())
      .post("/media/upload")
      .attach("files", Buffer.alloc(33), "x.png")
      .expect(413);
  });

  it("accepts text-only multipart requests without writing files", async () => {
    await request(app.getHttpServer())
      .post("/media/upload")
      .field("entityId", "1")
      .expect(201);
    expect(handleFile).not.toHaveBeenCalled();
  });

  it("passes JSON requests through without multipart parsing", async () => {
    await request(app.getHttpServer())
      .post("/media/upload")
      .send({ entityId: 1 })
      .expect(201);
    expect(handleFile).not.toHaveBeenCalled();
  });
});
