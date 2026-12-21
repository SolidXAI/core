import "reflect-metadata";
import {
  Controller,
  INestApplication,
  Module,
  Post,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AnyFilesInterceptor, MulterModule } from "@nestjs/platform-express";
import { mkdtemp, readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import request from "supertest";
import { MediaFilesInterceptor } from "../interceptors/media-files.interceptor";
import { dangerousMediaUploadFileFilter } from "./media-upload-file-filter";

const MESSAGE = "Dangerous file types are not allowed.";

@Controller("any")
class AnyController {
  @Post()
  @UseInterceptors(AnyFilesInterceptor())
  upload(@UploadedFiles() files: Express.Multer.File[]) {
    return { names: (files ?? []).map((f) => f.originalname) };
  }
}

@Controller("media")
class MediaController {
  @Post()
  @UseInterceptors(MediaFilesInterceptor([{ name: "files", maxCount: 20 }]))
  upload(@UploadedFiles() files: Express.Multer.File[]) {
    return { names: (files ?? []).map((f) => f.originalname) };
  }
}

describe("dangerousMediaUploadFileFilter", () => {
  let app: INestApplication;
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "solid-upload-filter-"));
    @Module({
      imports: [
        MulterModule.register({
          dest: directory,
          fileFilter: dangerousMediaUploadFileFilter,
        }),
      ],
      controllers: [AnyController, MediaController],
    })
    class TestModule {}
    app = await NestFactory.create(TestModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  });

  const post = (path = "/any") => request(app.getHttpServer()).post(path);
  const expectEmpty = async () => expect(await readdir(directory)).toEqual([]);

  it("rejects evil.html before it reaches disk", async () => {
    const res = await post()
      .attach("file", Buffer.from("<script>"), "evil.html")
      .expect(400);
    expect(res.body.message).toBe(MESSAGE);
    await expectEmpty();
  });

  it("rejects a dangerous mimetype on a safe extension", async () => {
    await post()
      .attach("file", Buffer.from("x"), {
        filename: "photo.png",
        contentType: "text/html",
      })
      .expect(400);
    await expectEmpty();
  });

  it("rejects multi-segment extensions", async () => {
    await post().attach("file", Buffer.from("x"), "photo.svg.png").expect(400);
    await expectEmpty();
  });

  it("accepts a safe file", async () => {
    const res = await post()
      .attach("file", Buffer.from("x"), {
        filename: "photo.png",
        contentType: "image/png",
      })
      .expect(201);
    expect(res.body.names).toEqual(["photo.png"]);
    for (const f of await readdir(directory)) await rm(join(directory, f));
  });

  it("leaves nothing on disk when one of several files is dangerous", async () => {
    await post()
      .attach("a", Buffer.from("x"), {
        filename: "ok.png",
        contentType: "image/png",
      })
      .attach("b", Buffer.from("<script>"), "evil.html")
      .expect(400);
    await expectEmpty();
  });

  it("rejects dangerous files through MediaFilesInterceptor", async () => {
    await post("/media")
      .attach("files", Buffer.from("x"), {
        filename: "ok.png",
        contentType: "image/png",
      })
      .attach("files", Buffer.from("<script>"), "evil.html")
      .expect(400);
    await expectEmpty();
  });
});
