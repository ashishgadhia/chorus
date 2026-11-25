// Chorus: boot and listen.
import { boot } from "./boot.js";

const { ctx, app, close } = await boot();
const server = app.listen(ctx.config.PORT, () => ctx.log.info({ port: ctx.config.PORT, env: ctx.config.DEPLOY_ENV, url: ctx.config.PUBLIC_URL }, "chorus listening"));
server.keepAliveTimeout = 65000;

const shutdown = (signal: string) => {
  ctx.log.info({ signal }, "chorus stopping");
  server.close(() => { close().finally(() => process.exit(0)); });
  setTimeout(() => process.exit(1), 10000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
