import type { Harness } from "@eta/agent";
import { createComputerExtension } from "./extension.ts";
import type { ComputerService } from "@eta/computer-use/service";
import { restrictedApplication, restrictedApplications } from "@eta/computer-use/policy";
import { SandboxDoc } from "../service/runtime/sandbox.ts";
import { createRunOwners } from "../service/runtime/run-owner.ts";

export async function createComputerRuntime(options: {
  harness: Harness;
  service: ComputerService;
  allowed(): Promise<boolean>;
  /** False when this Harness has no approval flow to ask the user with. */
  approvals: boolean;
}) {
  const owners = await createRunOwners({
    harness: options.harness,
    release: (owner) => options.service.release(owner),
    expired: "本次桌面控制请求已失效",
  });
  const refresh = async () => owners.enable(await options.allowed());
  const extension = createComputerExtension({
    service: options.service,
    allowed: () => options.allowed(),
    restricted: async (app, api, context) => {
      if ((await api.snapshot(SandboxDoc, context))?.mode === "danger-full-access") return [];
      // The approval hook runs before execution, so reaching this with an exact identifier means
      // the user approved it. Names and pids are resolved, and refused, by the native helper.
      const approved = options.approvals && app ? restrictedApplication(app) : undefined;
      return restrictedApplications.filter((id) => id !== approved);
    },
    owner: (api, context) => owners.acquire(api, context),
  });
  return { extension, refresh, close: () => owners.close() };
}
