import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createConsoleSender } from "./email.js";

describe("expéditeur de développement", () => {
  it("écrit le code dans le terminal et, si demandé, dans la boîte d'envoi de test", async () => {
    const lines: string[] = [];
    const file = join(await mkdtemp(join(tmpdir(), "timbak-")), "outbox.jsonl");
    await createConsoleSender((l) => lines.push(l), file).sendLoginCode("paul@exemple.fr", "123456");
    expect(lines).toEqual(["[email simulé] à paul@exemple.fr : code 123456"]);
    expect(JSON.parse((await readFile(file, "utf8")).trim())).toEqual({ to: "paul@exemple.fr", code: "123456" });
  });
});
