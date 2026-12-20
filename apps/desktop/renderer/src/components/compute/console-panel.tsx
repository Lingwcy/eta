import { useEffect, useState } from "react";
import { Download, Play, Terminal, Upload } from "lucide-react";
import type {
  ComputeExecInput,
  ComputeExecResult,
  ComputeFileTransferInput,
  ComputeSession,
} from "@eta/compute/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { RuntimeSelect } from "./shared";

interface Props {
  zh: boolean;
  accountId: string;
  sessions: readonly ComputeSession[];
  onExec: (input: ComputeExecInput) => Promise<ComputeExecResult>;
  onUpload: (input: ComputeFileTransferInput) => Promise<void>;
  onDownload: (input: ComputeFileTransferInput) => Promise<void>;
}

export function ConsolePanel({ zh, accountId, sessions, onExec, onUpload, onDownload }: Props) {
  const [sessionName, setSessionName] = useState(sessions[0]?.name ?? "");
  const [code, setCode] = useState("import torch\nprint('CUDA:', torch.cuda.is_available())");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ComputeExecResult | null>(null);
  const [transferMsg, setTransferMsg] = useState<string | null>(null);
  const [localPath, setLocalPath] = useState("");
  const [remotePath, setRemotePath] = useState("/content/");

  useEffect(() => {
    if (!sessions.some((s) => s.name === sessionName)) {
      setSessionName(sessions[0]?.name ?? "");
    }
  }, [sessions, sessionName]);

  const runCode = async () => {
    if (!sessionName || !code.trim()) return;
    setRunning(true);
    try {
      setResult(await onExec({ accountId, sessionName, code }));
    } finally {
      setRunning(false);
    }
  };

  const handleTransfer = async (mode: "upload" | "download") => {
    if (!sessionName || !localPath.trim() || !remotePath.trim()) return;
    setRunning(true);
    setTransferMsg(null);
    try {
      if (mode === "upload") {
        await onUpload({
          accountId,
          sessionName,
          localPath: localPath.trim(),
          remotePath: remotePath.trim(),
        });
        setTransferMsg(zh ? "文件已上传到实例。" : "Uploaded to runtime.");
      } else {
        await onDownload({
          accountId,
          sessionName,
          localPath: localPath.trim(),
          remotePath: remotePath.trim(),
        });
        setTransferMsg(zh ? "文件已下载到本地。" : "Downloaded from runtime.");
      }
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal size={15} className="text-subtle" aria-hidden="true" />
            <h2 className="text-sm font-medium text-heading">
              {zh ? "远端 Python 执行（colab exec）" : "Remote Python execution"}
            </h2>
          </div>
          <RuntimeSelect
            zh={zh}
            sessions={sessions}
            value={sessionName}
            onChange={setSessionName}
            compact
          />
        </div>

        <textarea
          value={code}
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void runCode();
            }
          }}
          rows={6}
          className="rounded-lg border border-border bg-surface-subtle p-3 font-mono text-xs text-heading outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400"
        />

        <div className="flex items-center justify-between">
          <span className="text-[11px] text-subtle">
            {zh ? "快捷键：⌘/Ctrl + Enter 运行" : "Shortcut: ⌘/Ctrl + Enter to run"}
          </span>
          <Button
            variant="default"
            size="sm"
            disabled={running || !sessionName || !code.trim()}
            onClick={() => void runCode()}
          >
            {running ? <Spinner size="sm" /> : <Play size={13} />}
            <span>{zh ? "执行" : "Run"}</span>
          </Button>
        </div>

        {result && (
          <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface-subtle p-3">
            <div className="flex items-center justify-between text-[11px] text-subtle">
              <span>
                Exit code: <strong className="text-heading">{result.exitCode}</strong>
              </span>
              <span>{result.durationMs} ms</span>
            </div>
            {result.stdout && (
              <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs text-heading">
                {result.stdout}
              </pre>
            )}
            {result.stderr && (
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs text-danger-text-600">
                {result.stderr}
              </pre>
            )}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
        <h3 className="text-sm font-medium text-heading">
          {zh ? "文件传输（Upload / Download）" : "File transfer"}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-subtle">
            <span>{zh ? "本地路径" : "Local path"}</span>
            <Input
              value={localPath}
              onChange={(event) => setLocalPath(event.target.value)}
              placeholder="/path/to/train.py"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-subtle">
            <span>{zh ? "远端路径" : "Remote path"}</span>
            <Input
              value={remotePath}
              onChange={(event) => setRemotePath(event.target.value)}
              placeholder="/content/train.py"
            />
          </label>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-emerald-600">{transferMsg ?? ""}</span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={running || !sessionName || !localPath.trim() || !remotePath.trim()}
              onClick={() => void handleTransfer("upload")}
            >
              <Upload size={13} />
              <span>{zh ? "上传" : "Upload"}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={running || !sessionName || !localPath.trim() || !remotePath.trim()}
              onClick={() => void handleTransfer("download")}
            >
              <Download size={13} />
              <span>{zh ? "下载" : "Download"}</span>
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
