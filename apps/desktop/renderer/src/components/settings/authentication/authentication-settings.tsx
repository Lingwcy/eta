import { describeError, localizedMessage, renderMessage, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import type { CustomProviderSummary } from "@eta/core/shared/custom-providers";
import type { DesktopLibrary } from "../../../../../src/bridge.ts";
import type { LoginMethod } from "../../../../../src/authentication.ts";
import { useAuthentication } from "@/agent/use-authentication";
import { SearchInput } from "@/components/ui/search-input";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { LoginDialog } from "./login-dialog";
import { ProviderList } from "./provider-list";
import { CustomProviderDialog } from "./custom-provider-dialog";
import {
  CustomProviderList,
  matchesCustomEmptyQuery,
  matchesCustomProviderQuery,
} from "./custom-provider-list";

export interface AuthenticationSettingsProps {
  library: DesktopLibrary;
  method: LoginMethod;
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  reconnect: () => void;
  refresh: () => Promise<void>;
}

export function AuthenticationSettings(props: AuthenticationSettingsProps) {
  useTranslation();
  const [query, setQuery] = useState("");
  const auth = useAuthentication(props.refresh);
  const [customDialog, setCustomDialog] = useState<
    { mode: "create" } | { mode: "edit"; providerId: string } | null
  >(null);
  const [deletingTarget, setDeletingTarget] = useState<CustomProviderSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<Message | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [customError, setCustomError] = useState<Message | null>(null);
  const mounted = useRef(true);
  const refreshEpoch = useRef(0);
  const deleteEpoch = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++refreshEpoch.current;
      ++deleteEpoch.current;
    };
  }, []);

  const isApiKey = props.method === "api_key";
  const customProviders = isApiKey ? (props.library.customProviders ?? []) : [];
  const providers = props.library.providers.filter((provider) =>
    provider.methods.includes(props.method),
  );
  const connected = props.library.credentials.filter(
    (credential) =>
      credential.type === props.method &&
      providers.some((provider) => provider.id === credential.providerId),
  );
  const search = query.trim().toLocaleLowerCase();
  const visibleCustom = customProviders.filter((provider) =>
    matchesCustomProviderQuery(provider, search),
  );
  const visible = providers.filter(
    (provider) =>
      !search ||
      `${provider.name} ${provider.id} ${provider.accountLabel ?? ""}`
        .toLocaleLowerCase()
        .includes(search),
  );
  visible.sort(
    (a, b) =>
      Number(connected.some((entry) => entry.providerId === b.id)) -
      Number(connected.some((entry) => entry.providerId === a.id)),
  );
  const controlsBusy = props.busy || auth.busy || auth.login?.status === "running";
  const editingProvider =
    customDialog?.mode === "edit"
      ? customProviders.find((entry) => entry.id === customDialog.providerId)
      : undefined;
  const hasVisibleCustomSurface =
    isApiKey &&
    (customProviders.length > 0 ? visibleCustom.length > 0 : matchesCustomEmptyQuery(search));

  const handleRefreshCustom = async (id: string) => {
    if (controlsBusy || refreshingId) return;
    const epoch = ++refreshEpoch.current;
    setRefreshingId(id);
    setCustomError(null);
    try {
      await window.eta.refreshCustomProvider(id);
      if (!mounted.current || refreshEpoch.current !== epoch) return;
      await props.refresh();
    } catch (error) {
      if (mounted.current && refreshEpoch.current === epoch) {
        setCustomError(
          describeError(error, localizedMessage("settings:customProvider.refreshFailed")),
        );
      }
    } finally {
      if (mounted.current && refreshEpoch.current === epoch) {
        setRefreshingId(null);
      }
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingTarget || deleting) return;
    const target = deletingTarget;
    const epoch = ++deleteEpoch.current;
    setDeleting(true);
    setDeleteError(null);
    try {
      await window.eta.deleteCustomProvider(target.id);
      if (!mounted.current || deleteEpoch.current !== epoch) return;
      await props.refresh();
      if (!mounted.current || deleteEpoch.current !== epoch) return;
      setDeletingTarget(null);
    } catch (error) {
      if (mounted.current && deleteEpoch.current === epoch) {
        setDeleteError(
          describeError(error, localizedMessage("settings:customProvider.deleteFailed")),
        );
      }
    } finally {
      if (mounted.current && deleteEpoch.current === epoch) {
        setDeleting(false);
      }
    }
  };

  return (
    <div>
      {auth.error && !auth.login && (
        <div className="mb-4">
          <Alert>{renderMessage(auth.error)}</Alert>
        </div>
      )}
      {customError && (
        <div className="mb-4">
          <Alert>{renderMessage(customError)}</Alert>
        </div>
      )}
      {isApiKey ? (
        <div className="mb-4 flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <SearchInput
              aria-label={t("settings:authenticationSettings.searchModelProviders")}
              placeholder={t("settings:authenticationSettings.searchProviderNames")}
              value={query}
              onValueChange={setQuery}
            />
          </div>
          <Button
            variant="secondary"
            size="compact"
            disabled={controlsBusy}
            onClick={() => {
              setCustomError(null);
              setCustomDialog({ mode: "create" });
            }}
          >
            <Plus size={13.5} aria-hidden="true" />
            {t("settings:customProvider.addButton")}
          </Button>
        </div>
      ) : (
        <div className="mb-4">
          <SearchInput
            aria-label={t("settings:authenticationSettings.searchModelProviders")}
            placeholder={t("settings:authenticationSettings.searchProviderNames")}
            value={query}
            onValueChange={setQuery}
          />
        </div>
      )}

      {isApiKey && (
        <CustomProviderList
          providers={visibleCustom}
          totalCount={customProviders.length}
          search={search}
          busy={controlsBusy}
          refreshingId={refreshingId}
          onAdd={() => {
            setCustomError(null);
            setCustomDialog({ mode: "create" });
          }}
          onEdit={(provider) => {
            setCustomError(null);
            setCustomDialog({ mode: "edit", providerId: provider.id });
          }}
          onRefresh={(id) => void handleRefreshCustom(id)}
          onDelete={(provider) => {
            setDeleteError(null);
            setDeletingTarget(provider);
          }}
        />
      )}

      {isApiKey && customProviders.length > 0 && visible.length > 0 && (
        <h3 className="mb-1.5 px-1 text-[11px] font-medium text-muted">
          {t("settings:customProvider.builtinSectionTitle")}
        </h3>
      )}

      {(visible.length > 0 || !hasVisibleCustomSurface) && (
        <ProviderList
          providers={visible}
          library={props.library}
          method={props.method}
          busy={controlsBusy}
          onLogin={(provider) => void auth.start(provider, props.method)}
          onRemove={(provider) =>
            void props.act(async () => {
              await window.eta.removeCredential(provider, props.method);
              props.reconnect();
            })
          }
        />
      )}

      <LoginDialog
        auth={auth}
        name={
          props.library.providers.find((provider) => provider.id === auth.login?.provider)?.name ??
          t("settings:authenticationSettings.modelProviders")
        }
      />

      {isApiKey && (
        <>
          <CustomProviderDialog
            open={
              customDialog !== null &&
              (customDialog.mode === "create" || editingProvider !== undefined)
            }
            provider={editingProvider}
            busy={controlsBusy}
            onOpenChange={(open) => {
              if (!open) setCustomDialog(null);
            }}
            onSaved={props.refresh}
          />
          <Dialog
            open={deletingTarget !== null}
            onOpenChange={(open) => {
              if (!open && !deleting) {
                ++deleteEpoch.current;
                setDeletingTarget(null);
                setDeleteError(null);
              }
            }}
          >
            {deletingTarget && (
              <DialogContent variant="compact-form">
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleConfirmDelete();
                  }}
                >
                  <DialogHeader
                    title={t("settings:customProvider.deleteConfirmTitle")}
                    closeLabel={t("settings:customProvider.cancel")}
                    disabled={deleting}
                    onClose={() => {
                      if (!deleting) {
                        ++deleteEpoch.current;
                        setDeletingTarget(null);
                        setDeleteError(null);
                      }
                    }}
                  />
                  <p className="text-xs/5 text-subtle">
                    {t("settings:customProvider.deleteConfirmDescription", {
                      name: deletingTarget.name,
                    })}
                  </p>
                  {deleteError && <Alert>{renderMessage(deleteError)}</Alert>}
                  <DialogFooter>
                    <Button
                      variant="ghost-muted"
                      size="compact"
                      disabled={deleting}
                      onClick={() => {
                        ++deleteEpoch.current;
                        setDeletingTarget(null);
                        setDeleteError(null);
                      }}
                    >
                      {t("settings:customProvider.cancel")}
                    </Button>
                    <Button
                      variant="ghost-destructive"
                      size="compact"
                      type="submit"
                      disabled={deleting}
                    >
                      {deleting
                        ? t("settings:customProvider.deleting")
                        : t("settings:customProvider.delete")}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            )}
          </Dialog>
        </>
      )}
    </div>
  );
}
