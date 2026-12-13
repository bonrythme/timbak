import { buildServer } from "./server.js";

const port = Number(process.env["PORT"] ?? 3000);
const server = buildServer();

server.listen({ port, host: "0.0.0.0" }).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
