import { startService } from "../../../src/service/index.js";
import { semanticAuthorityKey } from "../../../src/service/semantic-authority.js";

let service;
let resume;
process.on("message", async (message) => {
  try {
    if (message.type === "start") {
      service = await startService({ ...message.options, port: 0,
        env: { ...process.env, ...message.options.env }, logger: () => {} });
      process.send({ type: "ready", port: service.server.address().port, driver: service.store.driver });
    } else if (message.type === "pause-semantic-confirm") {
      const original = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
      service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
        if (entry.kind === "semantic" && entry.key === semanticAuthorityKey()) {
          process.send({ type: "paused" });
          await new Promise((resolve) => { resume = resolve; });
          service.store.compareAndSetScopedAuthorityWithGuards = original;
        }
        return original(entry);
      };
      process.send({ type: "armed" });
    } else if (message.type === "resume") {
      resume?.();
    } else if (message.type === "stop") {
      service?.sync?.stop();
      service?.store?.close?.();
      service?.server?.closeAllConnections?.();
      await new Promise((resolve) => service?.server ? service.server.close(resolve) : resolve());
      process.send({ type: "stopped" });
      process.disconnect();
    }
  } catch (error) {
    process.send({ type: "error", message: error?.message ?? String(error) });
  }
});
