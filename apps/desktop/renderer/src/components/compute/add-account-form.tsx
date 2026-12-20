import { useState } from "react";
import type { AddComputeAccountInput, ComputeAuthStrategy } from "@eta/compute/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { SELECT_CLASS_NAME } from "./shared";

interface Props {
  zh: boolean;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: AddComputeAccountInput) => Promise<void>;
}

export function AddAccountForm({ zh, busy, onCancel, onSubmit }: Props) {
  const [label, setLabel] = useState("");
  const [authStrategy, setAuthStrategy] = useState<ComputeAuthStrategy>("oauth2");
  const [configPath, setConfigPath] = useState("");
  const [oauthConfigPath, setOauthConfigPath] = useState("");

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedLabel = label.trim();
    if (!trimmedLabel) return;
    await onSubmit({
      provider: "colab",
      label: trimmedLabel,
      authStrategy,
      ...(configPath.trim() ? { configPath: configPath.trim() } : {}),
      ...(oauthConfigPath.trim() ? { oauthConfigPath: oauthConfigPath.trim() } : {}),
    });
    setLabel("");
    setConfigPath("");
    setOauthConfigPath("");
  };

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      className="flex max-w-lg flex-col gap-4 rounded-xl border border-border bg-surface p-5"
    >
      <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
        <span>{zh ? "账号名称" : "Account label"}</span>
        <Input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder={zh ? "例如：个人 Pro / 团队 A100" : "e.g. Personal Pro"}
          required
        />
      </label>

      <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
        <span>{zh ? "认证方式" : "Auth strategy"}</span>
        <select
          value={authStrategy}
          onChange={(event) => setAuthStrategy(event.target.value as ComputeAuthStrategy)}
          className={SELECT_CLASS_NAME}
        >
          <option value="oauth2">OAuth2 (google-colab-cli default)</option>
          <option value="adc">ADC (Application Default Credentials)</option>
        </select>
      </label>

      <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
        <span>{zh ? "会话状态文件路径（可选）" : "Session config path (optional)"}</span>
        <Input
          value={configPath}
          onChange={(event) => setConfigPath(event.target.value)}
          placeholder="~/.config/colab-cli/sessions.json"
        />
      </label>

      <label className="flex flex-col gap-1.5 text-xs font-medium text-heading">
        <span>{zh ? "OAuth 客户端配置路径（可选）" : "OAuth client config path (optional)"}</span>
        <Input
          value={oauthConfigPath}
          onChange={(event) => setOauthConfigPath(event.target.value)}
          placeholder="~/.colab-cli-oauth-config.json"
        />
      </label>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" type="button" onClick={onCancel}>
          {zh ? "取消" : "Cancel"}
        </Button>
        <Button variant="default" size="sm" type="submit" disabled={busy || !label.trim()}>
          {busy && <Spinner size="sm" />}
          <span>{zh ? "保存并连接" : "Save & connect"}</span>
        </Button>
      </div>
    </form>
  );
}
