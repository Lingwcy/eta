import { useMemo, useState } from "react";
import { useRouter } from "expo-router";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Cloud,
  ListFilter,
  LoaderCircle,
  MessagesSquare,
  Plus,
  Search,
  Settings,
  UserRound,
  X,
} from "lucide-react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobile, useUpdater } from "../provider.tsx";
import { useI18n } from "../i18n/index.ts";
import { groupFor, rootGroup } from "../bot/contracts.ts";
import { colors, common, ListGroup, Sheet, useAction } from "../ui.tsx";
import { BrandSplash } from "../components/splash.tsx";
import { EtaMark } from "../components/eta-mark.tsx";
import { ConnectionBanner, ErrorStrip, PendingNotice } from "../components/chat-status.tsx";
import { UpdateBanner } from "../components/update-banner.tsx";
import { DestinationMenu, MenuItem, ThreadMenu } from "../components/conversation-menu.tsx";
import { SettingsScreen } from "./settings.tsx";
import { age, conversationSections, destinations, type Filter } from "./library-model.ts";

export function LibraryScreen() {
  const { state } = useMobile();
  if (state.status === "loading") return <BrandSplash />;
  if (!state.url) return <SettingsScreen onboarding />;
  return <ConnectedLibrary key={state.url} />;
}

function ConnectedLibrary() {
  const { state, store } = useMobile();
  const { updater, update } = useUpdater();
  const { m } = useI18n();
  const { navigation: nav } = m;
  const router = useRouter();
  const { busy, run } = useAction();
  const [filter, setFilter] = useState<Filter>("threads");
  const [scope, setScope] = useState<string>();
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [query, setQuery] = useState<string>();
  const [menu, setMenu] = useState<"scope" | "filter">();
  const [manage, setManage] = useState<string>();
  const { library, desktopName } = state;
  const desktop = !!desktopName;
  const targets = useMemo(() => (library ? destinations(library, m) : []), [library, m]);
  const target = targets.find((item) => item.id === scope);
  const scopeId = target?.id;
  const managed = manage && library?.threads.find((item) => item.id === manage);
  const sections = useMemo(
    () =>
      library
        ? conversationSections(library, desktop, m, filter, query ?? "", scopeId).map((group) =>
            collapsed.has(group.id) && !query ? { ...group, data: [] } : group,
          )
        : [],
    [library, desktop, m, filter, query, scopeId, collapsed],
  );
  const available = state.status === "connected" && !state.sending && !busy;
  const settings = () => router.push("/settings");
  const chat = () => router.push("/chat");
  const create = (workspaceId?: string) => {
    if (!available) return;
    if (!targets.length) return setMenu("scope");
    const fallback = desktop
      ? rootGroup.id
      : (targets.find((item) => item.id === state.workspaceId) ?? targets[0])?.id;
    store.newThread(workspaceId ?? scopeId ?? fallback);
    chat();
  };
  const close = () => setMenu(undefined);
  const options = [
    { id: "threads", icon: MessagesSquare, label: m.sidebar.threads },
    { id: "running", icon: LoaderCircle, label: m.conversation.running },
    { id: "archived", icon: Archive, label: m.sidebar.archivedThreads },
  ] as const;
  return (
    <SafeAreaView style={common.screen}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.container}
      >
        <View style={styles.top}>
          <EtaMark size={34} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m.sidebar.projects}
            onPress={() => setMenu("scope")}
            style={styles.remote}
          >
            <Cloud color={colors.secondary} size={20} />
            <Text numberOfLines={1} style={styles.remoteLabel}>
              {target?.name ?? (desktop ? nav.remote : "Bot")}
            </Text>
            <ChevronDown color={colors.muted} size={15} />
          </Pressable>
          <View style={styles.spacer} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={nav.filter}
            onPress={() => setMenu("filter")}
            style={[styles.tool, styles.filter]}
          >
            <ListFilter size={20} color={filter === "threads" ? colors.secondary : colors.link} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m.sidebar.connectionSettings}
            onPress={settings}
            style={[styles.tool, styles.profile]}
          >
            <UserRound size={18} color={colors.secondary} />
          </Pressable>
        </View>
        {state.status !== "connected" ? (
          <ConnectionBanner
            reconnecting={state.status === "reconnecting"}
            message={state.error}
            url={state.url}
            busy={busy}
            onReconnect={() => void run(() => store.reconnect())}
            onSettings={settings}
          />
        ) : (
          state.error && <ErrorStrip message={state.error} />
        )}
        <UpdateBanner update={update} updater={updater} />
        {filter !== "threads" && (
          <Pressable style={styles.activeFilter} onPress={() => setFilter("threads")}>
            <Text style={styles.caption}>
              {filter === "archived" ? m.sidebar.archivedThreads : m.conversation.running}
            </Text>
            <X size={15} color={colors.muted} />
          </Pressable>
        )}
        <SectionList
          style={styles.list}
          contentContainerStyle={styles.content}
          sections={sections}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          stickySectionHeadersEnabled={false}
          keyExtractor={(item) => item.id}
          renderSectionHeader={({ section }) => {
            const folded = !query && collapsed.has(section.id);
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: !folded }}
                onPress={() => {
                  if (query) return;
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (folded) next.delete(section.id);
                    else next.add(section.id);
                    return next;
                  });
                }}
                onLongPress={() => create(section.id)}
                style={styles.group}
              >
                <Cloud size={16} color={colors.muted} />
                <Text numberOfLines={1} style={styles.groupName}>
                  {section.name}
                </Text>
                {folded ? (
                  <ChevronRight size={14} color={colors.muted} />
                ) : (
                  <ChevronDown size={14} color={colors.muted} />
                )}
              </Pressable>
            );
          }}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              disabled={!available}
              onLongPress={() => setManage(item.id)}
              onPress={() => {
                void run(() => store.open(item.id));
                chat();
              }}
              style={({ pressed }) => [styles.thread, pressed && styles.pressed]}
            >
              <Text numberOfLines={1} style={[styles.threadName, item.running && styles.strong]}>
                {item.title || m.sidebar.untitledThread}
              </Text>
              {item.running && available ? (
                <View accessibilityLabel={m.conversation.running} style={styles.dot} />
              ) : (
                <Text style={styles.caption}>{age(item.createdAt, nav)}</Text>
              )}
            </Pressable>
          )}
          ListEmptyComponent={
            <View style={styles.blank}>
              <Text style={styles.caption}>
                {query || filter === "running"
                  ? nav.none
                  : filter === "archived"
                    ? m.sidebar.noArchivedHint
                    : nav.empty}
              </Text>
            </View>
          }
        />
        {state.pending && !state.sending && (
          <PendingNotice
            sending={false}
            prompt={state.pending.prompt}
            imageCount={state.pending.images?.length}
            busy={busy}
            connected={state.status === "connected"}
            onRetry={() => void run(() => store.retrySend())}
          />
        )}
        <View style={styles.bottom}>
          {query === undefined ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={m.chat.newChatLabel}
              disabled={!available}
              onPress={() => create()}
              style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
            >
              <Plus color={colors.text} size={19} />
              <Text numberOfLines={1} style={styles.placeholder}>
                {target
                  ? `${m.sidebar.newChat} · ${target.name}`
                  : desktop
                    ? nav.newRemote
                    : m.sidebar.newChat}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.pill}>
              <Search size={18} color={colors.muted} />
              <TextInput
                accessibilityLabel={nav.search}
                style={styles.input}
                placeholder={nav.search}
                placeholderTextColor={colors.muted}
                autoFocus
                value={query}
                onChangeText={setQuery}
                autoCorrect={false}
                returnKeyType="search"
              />
            </View>
          )}
          <Pressable
            style={({ pressed }) => [styles.search, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={query === undefined ? nav.search : m.common.close}
            onPress={() => setQuery(query === undefined ? "" : undefined)}
          >
            {query === undefined ? (
              <Search size={20} color={colors.text} />
            ) : (
              <X size={20} color={colors.text} />
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
      {menu === "filter" && (
        <Sheet visible title={nav.filter} onClose={close}>
          <ListGroup>
            {options.map((item) => (
              <MenuItem
                key={item.id}
                label={item.label}
                icon={item.icon}
                selected={filter === item.id}
                onPress={() => {
                  setFilter(item.id);
                  close();
                }}
              />
            ))}
          </ListGroup>
        </Sheet>
      )}
      {menu === "scope" && (
        <DestinationMenu close={close} selected={scopeId} choose={setScope} onCreate={chat}>
          <MenuItem
            label={desktopName || state.url || m.sidebar.connectionSettings}
            icon={Settings}
            onPress={() => {
              close();
              settings();
            }}
          />
          <MenuItem
            label={nav.scope}
            icon={Cloud}
            selected={!target}
            onPress={() => {
              setScope(undefined);
              close();
            }}
          />
        </DestinationMenu>
      )}
      {managed && (
        <ThreadMenu
          thread={managed}
          close={() => setManage(undefined)}
          newChat={() =>
            create(
              desktop && library
                ? groupFor(library, managed.workspaceId, managed)
                : managed.workspaceId,
            )
          }
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, width: "100%", maxWidth: 760, alignSelf: "center" },
  top: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
  },
  remote: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    height: 40,
    paddingHorizontal: 16,
    marginLeft: 15,
    marginRight: 12,
    borderRadius: 24,
    backgroundColor: colors.soft,
    gap: 8,
  },
  remoteLabel: { flexShrink: 1, fontWeight: "600", fontSize: 16, color: colors.secondary },
  spacer: { flex: 1 },
  tool: {
    width: 48,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
    backgroundColor: colors.soft,
  },
  filter: { borderTopRightRadius: 9, borderBottomRightRadius: 9 },
  profile: { marginLeft: 2, borderTopLeftRadius: 9, borderBottomLeftRadius: 9 },
  list: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 20 },
  activeFilter: {
    marginLeft: 16,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.surfaceSubtle,
    borderRadius: 20,
    padding: 10,
  },
  group: { flexDirection: "row", alignItems: "center", minHeight: 40, gap: 8, marginTop: 4 },
  groupName: { flex: 1, color: colors.muted, fontSize: 14, fontWeight: "600" },
  thread: {
    minHeight: 48,
    alignItems: "center",
    flexDirection: "row",
    paddingLeft: 24,
    gap: 14,
    borderRadius: 12,
  },
  threadName: { flex: 1, color: colors.text, fontSize: 17, letterSpacing: -0.22 },
  strong: { fontWeight: "600" },
  caption: { fontSize: 14, color: colors.muted },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  blank: { flex: 1, alignItems: "center", justifyContent: "center" },
  bottom: { flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  pill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    height: 49,
    borderRadius: 26,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 10,
  },
  search: {
    alignItems: "center",
    justifyContent: "center",
    width: 49,
    height: 49,
    borderRadius: 26,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  placeholder: { fontSize: 17, color: colors.muted, flex: 1 },
  input: { flex: 1, fontSize: 16, color: colors.text },
  pressed: { backgroundColor: colors.soft },
});
