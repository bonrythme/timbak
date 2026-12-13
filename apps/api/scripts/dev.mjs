// Développement : lance l'API et le worker des actions validées ensemble (Windows, macOS, Linux ; sans dépendance).
import { spawn } from "node:child_process";

const children = ["src/index.ts", "src/worker.ts"].map((entry) =>
  spawn("pnpm", ["exec", "tsx", "watch", "--env-file=../../.env", entry], { stdio: "inherit", shell: process.platform === "win32" }),
);
const stop = () => children.forEach((c) => c.kill("SIGTERM"));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
children.forEach((c) => c.on("exit", (code) => { stop(); process.exitCode = code ?? 0; }));
