import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import type {
  AddComputeAccountInput,
  ComputeAuthStrategy,
  ComputeProviderId,
} from "@eta/compute/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { computePlatform, computePlatforms, PlatformIcon } from "./platforms";

interface Props {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: AddComputeAccountInput) => Promise<boolean>;
}

export function AddAccountDialog({ open, busy, onOpenChange, onSubmit }: Props) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      {open && (
        <AddAccountForm busy={busy} onClose={() => onOpenChange(false)} onSubmit={onSubmit} />
      )}
    </Dialog>
  );
}

/** Platform-specific connection settings, merged into the account input on submit. */
interface ColabSettings {
  authStrategy: ComputeAuthStrategy;
  configPath: string;
  oauthConfigPath: string;
}

interface ApiSettings {
  apiKey: string;
  defaultImage: string;
  defaultRegion: string;
  apiBaseUrl: string;
}

function AddAccountForm({
  busy,
  onClose,
  onSubmit,
}: {
  busy: boolean;
  onClose: () => void;
  onSubmit: Props["onSubmit"];
}) {
  useTranslation();
  const nameInput = useRef<HTMLInputElement>(null);
  const [provider, setProvider] = useState<ComputeProviderId>(computePlatforms[0]!.id);
  const [label, setLabel] = useState("");
  const [colab, setColab] = useState<ColabSettings>({
    authStrategy: "oauth2",
    configPath: "",
    oauthConfigPath: "",
  });
  const [api, setApi] = useState<ApiSettings>({
    apiKey: "",
    defaultImage: "",
    defaultRegion: "",
    apiBaseUrl: "",
  });

  const platform = computePlatform(provider);
  const isApi = platform.capabilities.kind === "api";
  const canSubmit = Boolean(label.trim()) && (!isApi || Boolean(api.apiKey.trim()));

  const submit = async () => {
    const trimmed = label.trim();
    if (!canSubmit || busy) return;
    const added = await onSubmit({
      provider,
      label: trimmed,
      ...(provider === "colab"
        ? {
            authStrategy: colab.authStrategy,
            ...(colab.configPath.trim() ? { configPath: colab.configPath.trim() } : {}),
            ...(colab.oauthConfigPath.trim()
              ? { oauthConfigPath: colab.oauthConfigPath.trim() }
              : {}),
          }
        : {
            authStrategy: "token",
            apiKey: api.apiKey.trim(),
            ...(api.defaultImage.trim() ? { defaultImage: api.defaultImage.trim() } : {}),
            ...(api.defaultRegion.trim() ? { defaultRegion: api.defaultRegion.trim() } : {}),
            ...(api.apiBaseUrl.trim() ? { apiBaseUrl: api.apiBaseUrl.trim() } : {}),
          }),
    });
    if (added) onClose();
  };

  return (
    <DialogContent variant="compact-form" initialFocus={nameInput}>
      <form
        className="flex min-h-0 flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <DialogHeader
          title={t("compute:add.title")}
          closeLabel={t("compute:action.cancel")}
          disabled={busy}
        />
        <Select
          variant="menu"
          size="compact"
          value={provider}
          options={computePlatforms.map((item) => ({
            value: item.id,
            label: item.name,
            icon: <PlatformIcon provider={item.id} />,
          }))}
          label={t("compute:add.platform")}
          disabled={busy}
          onValueChange={setProvider}
        />
        <Input
          variant="compact"
          ref={nameInput}
          aria-label={t("compute:add.name")}
          placeholder={t("compute:add.name")}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          disabled={busy}
          required
        />
        {provider === "colab" ? (
          <ColabFields value={colab} busy={busy} onChange={setColab} />
        ) : (
          <ApiTokenFields
            provider={provider}
            defaultBaseUrl={platform.capabilities.defaultBaseUrl}
            value={api}
            busy={busy}
            onChange={setApi}
          />
        )}
        <DialogFooter>
          <Button variant="ghost-muted" size="compact" disabled={busy} onClick={onClose}>
            {t("compute:action.cancel")}
          </Button>
          <Button size="compact" type="submit" disabled={busy || !canSubmit}>
            {busy && <Spinner size="xs" />}
            {t("compute:add.submit")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function ColabFields({
  value,
  busy,
  onChange,
}: {
  value: ColabSettings;
  busy: boolean;
  onChange: (value: ColabSettings) => void;
}) {
  const [advanced, setAdvanced] = useState(false);
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-subtle">{t("compute:add.auth")}</span>
        <SegmentedControl
          aria-label={t("compute:add.auth")}
          value={value.authStrategy}
          disabled={busy}
          options={[
            { value: "oauth2", label: "OAuth" },
            { value: "adc", label: "ADC" },
          ]}
          onValueChange={(authStrategy) => onChange({ ...value, authStrategy })}
        />
      </div>
      <div className="flex">
        <Button
          variant="ghost-muted"
          size="toolbar"
          aria-expanded={advanced}
          onClick={() => setAdvanced((open) => !open)}
        >
          <ChevronRight
            size={13}
            aria-hidden="true"
            className={
              advanced
                ? "rotate-90 transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none"
                : "transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none"
            }
          />
          {t("compute:add.advanced")}
        </Button>
      </div>
      {advanced && (
        <div className="flex flex-col gap-2">
          <Input
            variant="compact"
            aria-label={t("compute:add.sessionsPath")}
            placeholder="~/.config/colab-cli/sessions.json"
            value={value.configPath}
            onChange={(event) => onChange({ ...value, configPath: event.target.value })}
            disabled={busy}
          />
          <Input
            variant="compact"
            aria-label={t("compute:add.oauthPath")}
            placeholder={t("compute:add.oauthPath")}
            value={value.oauthConfigPath}
            onChange={(event) => onChange({ ...value, oauthConfigPath: event.target.value })}
            disabled={busy}
          />
        </div>
      )}
    </>
  );
}

function ApiTokenFields({
  provider,
  defaultBaseUrl,
  value,
  busy,
  onChange,
}: {
  provider: ComputeProviderId;
  defaultBaseUrl?: string;
  value: ApiSettings;
  busy: boolean;
  onChange: (value: ApiSettings) => void;
}) {
  const [advanced, setAdvanced] = useState(false);
  const imageLabel =
    provider === "autodl" ? t("compute:add.defaultImageAutoDL") : t("compute:add.defaultImage");
  return (
    <>
      <Input
        variant="compact"
        type="password"
        autoComplete="off"
        aria-label={t("compute:add.apiKey")}
        placeholder={t("compute:add.apiKey")}
        value={value.apiKey}
        onChange={(event) => onChange({ ...value, apiKey: event.target.value })}
        disabled={busy}
        required
      />
      <div className="flex">
        <Button
          variant="ghost-muted"
          size="toolbar"
          aria-expanded={advanced}
          onClick={() => setAdvanced((open) => !open)}
        >
          <ChevronRight
            size={13}
            aria-hidden="true"
            className={
              advanced
                ? "rotate-90 transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none"
                : "transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none"
            }
          />
          {t("compute:add.advanced")}
        </Button>
      </div>
      {advanced && (
        <div className="flex flex-col gap-2">
          <Input
            variant="compact"
            aria-label={imageLabel}
            placeholder={provider === "autodl" ? "base-image-l2t43iu6uk" : imageLabel}
            value={value.defaultImage}
            onChange={(event) => onChange({ ...value, defaultImage: event.target.value })}
            disabled={busy}
          />
          <Input
            variant="compact"
            aria-label={t("compute:add.defaultRegion")}
            placeholder={
              provider === "autodl" ? "westDC3 / beijingDC2" : t("compute:add.defaultRegion")
            }
            value={value.defaultRegion}
            onChange={(event) => onChange({ ...value, defaultRegion: event.target.value })}
            disabled={busy}
          />
          <Input
            variant="compact"
            aria-label={t("compute:add.apiBaseUrl")}
            placeholder={defaultBaseUrl ?? t("compute:add.apiBaseUrl")}
            value={value.apiBaseUrl}
            onChange={(event) => onChange({ ...value, apiBaseUrl: event.target.value })}
            disabled={busy}
          />
        </div>
      )}
    </>
  );
}
