import type { Harness, ToolExecutionApi } from "@eta/agent";
import { LiveDoc, ROOT_CONVERSATION_ID } from "@eta/agent";
import type { Context } from "@earendil-works/chord/context";
import type { BrowserService } from "@eta/browser-use/service";
import type { BrowserAccess } from "@eta/browser-use/protocol";
import { ApprovalsDoc } from "../service/runtime/approval-doc.ts";
import { SandboxDoc } from "../service/runtime/sandbox.ts";
import { createRunOwners } from "../service/runtime/run-owner.ts";
import { approvedOrigins } from "./approvals.ts";
import { createBrowserExtension } from "./extension.ts";
import { createWorkspacePreview, uploadableFile } from "./preview.ts";

export async function createBrowserRuntime(options: {
  harness: Harness;
  service: BrowserService;
  cwd: string;
  /** Readable by the run's commands and removed with the runtime. */
  directory: string;
  /** Whether sandbox requests are currently decided by automatic review. */
  automaticReview(): Promise<boolean>;
  images(): Promise<boolean>;
}) {
  const owners = await createRunOwners({
    harness: options.harness,
    release: (owner) => options.service.release(owner),
    expired: "本次浏览器请求已失效",
  });
  const preview = createWorkspacePreview(options.cwd);
  const access = async (api: ToolExecutionApi, context: Context): Promise<BrowserAccess> => {
    const sandbox = await api.snapshot(SandboxDoc, context);
    if (sandbox?.mode === "danger-full-access")
      return { unrestricted: true, approvedOrigins: new Set() };
    const live = await api.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context);
    return {
      unrestricted: false,
      approvedOrigins: approvedOrigins(await api.snapshot(ApprovalsDoc, context), {
        rootRunId: live?.run?.inputs[0],
        revision: sandbox?.revision ?? 0,
        automatic: await options.automaticReview(),
      }),
    };
  };
  return {
    extension: createBrowserExtension({
      service: options.service,
      owner: (api, context) => owners.acquire(api, context),
      access,
      preview: (file) => preview.url(file),
      upload: (file, { unrestricted }) =>
        uploadableFile(file, { cwd: options.cwd, directory: options.directory, unrestricted }),
      directory: options.directory,
      images: () => options.images(),
    }),
    close: async () => {
      try {
        await owners.close();
      } finally {
        await preview.close();
      }
    },
  };
}
