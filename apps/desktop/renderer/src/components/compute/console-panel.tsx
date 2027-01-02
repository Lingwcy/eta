import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Check, Download, Upload } from "lucide-react";
import type {
  ComputeExecInput,
  ComputeExecResult,
  ComputeFileTransferInput,
  ComputeSession,
} from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { CodeEditor, pickRuntime, RuntimeSelect } from "./shared";

interface Props {
  accountId: string;
  sessions: readonly ComputeSession[];
  onExec: (input: ComputeExecInput) => Promise<ComputeExecResult | undefined>;
  onUpload: (input: ComputeFileTransferInput) => Promise<boolean>;
  onDownload: (input: ComputeFileTransferInput) => Promise<boolean>;
}

export function ConsolePanel({ accountId, sessions, onExec, onUpload, onDownload }: Props) {
  useTranslation();
  const [sessionName, setSessionName] = useState(() => pickRuntime(sessions, ""));
  const [code, setCode] = useState("import torch\nprint('CUDA:', torch.cuda.is_available())");
  const [running, setRunning] = useState(false);
  const [transferring, setTransferring] = useState<"upload" | "download" | null>(null);
  const [result, setResult] = useState<ComputeExecResult | null>(null);
  const [localPath, setLocalPath] = useState("");
  const [remotePath, setRemotePath] = useState("/content/");
  const [transferred, setTransferred] = useState<"upload" | "download" | null>(null);

  useEffect(() => {
    setSessionName((current) => pickRuntime(sessions, current));
  }, [sessions]);

  const busy = running || transferring !== null;

  const exec = async () => {
    if (!sessionName || !code.trim() || busy) return;
    setRunning(true);
    try {
      const next = await onExec({ accountId, sessionName, code });
      if (next) setResult(next);
    } finally {
      setRunning(false);
    }
  };

  const transfer = async (mode: "upload" | "download") => {
    if (!sessionName || !localPath.trim() || !remotePath.trim() || busy) return;
    setTransferring(mode);
    setTransferred(null);
    try {
      const input = {
        accountId,
        sessionName,
        localPath: localPath.trim(),
        remotePath: remotePath.trim(),
      };
      if (await (mode === "upload" ? onUpload(input) : onDownload(input))) setTransferred(mode);
    } finally {
      setTransferring(null);
    }
  };

  const canTransfer = !busy && Boolean(sessionName && localPath.trim() && remotePath.trim());

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2">
        <CodeEditor
          rows={6}
          aria-label={t("compute:console.code")}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void exec();
            }
          }}
        />
        <div className="flex items-center gap-2">
          <RuntimeSelect sessions={sessions} value={sessionName} onChange={setSessionName} />
          <div className="flex min-w-0 flex-1 items-center">
            {result && (
              <span
                className={cn(
                  "inline-flex max-w-full items-center truncate rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums",
                  result.exitCode === 0
                    ? "bg-success-tint-50 text-success-text-600"
                    : "bg-danger-tint-50 text-danger-text-600",
                )}
              >
                {t("compute:console.exit", { code: result.exitCode, ms: result.durationMs })}
              </span>
            )}
          </div>
          <Button
            size="compact"
            title="⌘↵"
            disabled={busy || !sessionName || !code.trim()}
            onClick={() => void exec()}
          >
            {running && <Spinner size="xs" />}
            {t("compute:action.run")}
          </Button>
        </div>
        {result && (result.stdout || result.stderr) && (
          <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-contrast/[0.035] p-3 font-mono text-xs/5 text-heading">
            {result.stdout}
            {result.stderr && <span className="text-danger-text-600">{result.stderr}</span>}
          </pre>
        )}
      </section>

      <div className="flex items-center gap-1.5 rounded-xl bg-contrast/[0.035] p-1.5">
        <div className="min-w-0 flex-1">
          <Input
            variant="tonal-compact"
            aria-label={t("compute:console.localPath")}
            placeholder={t("compute:console.localPath")}
            value={localPath}
            onChange={(event) => setLocalPath(event.target.value)}
          />
        </div>
        <ArrowLeftRight size={13} className="shrink-0 text-muted" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <Input
            variant="tonal-compact"
            aria-label={t("compute:console.remotePath")}
            placeholder={t("compute:console.remotePath")}
            value={remotePath}
            onChange={(event) => setRemotePath(event.target.value)}
          />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t("compute:console.upload")}
            title={
              transferred === "upload" ? t("compute:console.uploaded") : t("compute:console.upload")
            }
            disabled={!canTransfer}
            onClick={() => void transfer("upload")}
          >
            {transferring === "upload" ? (
              <Spinner size="xs" />
            ) : transferred === "upload" ? (
              <Check size={13.5} className="text-success-text-600" />
            ) : (
              <Upload size={13.5} />
            )}
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t("compute:console.download")}
            title={
              transferred === "download"
                ? t("compute:console.downloaded")
                : t("compute:console.download")
            }
            disabled={!canTransfer}
            onClick={() => void transfer("download")}
          >
            {transferring === "download" ? (
              <Spinner size="xs" />
            ) : transferred === "download" ? (
              <Check size={13.5} className="text-success-text-600" />
            ) : (
              <Download size={13.5} />
            )}
          </Button>
        </div>
      </div>
      {transferred && (
        <p className="-mt-2 px-1 text-xs text-subtle" role="status">
          {transferred === "upload"
            ? t("compute:console.uploaded")
            : t("compute:console.downloaded")}
        </p>
      )}
    </div>
  );
}
