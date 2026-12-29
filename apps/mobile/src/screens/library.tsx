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
          <EtaMark size={30} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m.sidebar.projects}
            onPress={() => setMenu("scope")}
            style={({ pressed }) => [styles.remote, pressed && styles.pressedSoft]}
          >
            <Cloud color={colors.secondary} size={15} strokeWidth={1.9} />
            <Text numberOfLines={1} style={styles.remoteLabel}>
              {target?.name ?? (desktop ? nav.remote : "Bot")}
            </Text>
            <ChevronDown color={colors.muted} size={13} strokeWidth={2} />
          </Pressable>
          <View style={styles.spacer} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={nav.filter}
            onPress={() => setMenu("filter")}
            style={({ pressed }) => [styles.tool, styles.filter, pressed && styles.pressedSoft]}
          >
            <ListFilter
              size={16}
              strokeWidth={1.9}
              color={filter === "threads" ? colors.secondary : colors.link}
            />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m.sidebar.connectionSettings}
            onPress={settings}
            style={({ pressed }) => [styles.tool, styles.profile, pressed && styles.pressedSoft]}
          >
            <UserRound size={15} strokeWidth={1.9} color={colors.secondary} />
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
          <Pressable
            style={({ pressed }) => [styles.activeFilter, pressed && styles.pressedSoft]}
            onPress={() => setFilter("threads")}
          >
            <Text style={styles.activeFilterLabel}>
              {filter === "archived" ? m.sidebar.archivedThreads : m.conversation.running}
            </Text>
            <X size={13} strokeWidth={2} color={colors.muted} />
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
                <Cloud size={14} strokeWidth={1.85} color={colors.muted} />
                <Text numberOfLines={1} style={styles.groupName}>
                  {section.name}
                </Text>
                {folded ? (
                  <ChevronRight size={13} strokeWidth={2} color={colors.muted} />
                ) : (
                  <ChevronDown size={13} strokeWidth={2} color={colors.muted} />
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
              <Plus color={colors.ink} size={16} strokeWidth={2} />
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
              <Search size={15} strokeWidth={1.9} color={colors.muted} />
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
            style={({ pressed }) => [styles.search, pressed && styles.pressedSoft]}
            accessibilityRole="button"
            accessibilityLabel={query === undefined ? nav.search : m.common.close}
            onPress={() => setQuery(query === undefined ? "" : undefined)}
          >
            {query === undefined ? (
              <Search size={16} strokeWidth={1.9} color={colors.ink} />
            ) : (
              <X size={16} strokeWidth={2} color={colors.ink} />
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
    paddingTop: 8,
    paddingBottom: 10,
  },
  remote: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    height: 34,
    paddingHorizontal: 12,
    marginLeft: 12,
    marginRight: 10,
    borderRadius: 17,
    backgroundColor: colors.surfaceGrouped,
    gap: 6,
  },
  remoteLabel: {
    flexShrink: 1,
    fontWeight: "600",
    fontSize: 13.5,
    letterSpacing: -0.15,
    color: colors.ink,
  },
  spacer: { flex: 1 },
  tool: {
    width: 38,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 17,
    backgroundColor: colors.surfaceGrouped,
  },
  filter: { borderTopRightRadius: 7, borderBottomRightRadius: 7 },
  profile: { marginLeft: 2, borderTopLeftRadius: 7, borderBottomLeftRadius: 7 },
  list: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 14, paddingBottom: 16 },
  activeFilter: {
    marginLeft: 16,
    marginBottom: 4,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    height: 28,
    gap: 6,
    backgroundColor: colors.surfaceGrouped,
    borderRadius: 14,
    paddingHorizontal: 10,
  },
  activeFilterLabel: { fontSize: 12, fontWeight: "500", color: colors.secondary },
  group: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 34,
    gap: 7,
    marginTop: 8,
    paddingHorizontal: 4,
  },
  groupName: {
    flex: 1,
    color: colors.muted,
    fontSize: 12.5,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  thread: {
    minHeight: 40,
    alignItems: "center",
    flexDirection: "row",
    paddingLeft: 22,
    paddingRight: 8,
    gap: 12,
    borderRadius: 10,
  },
  threadName: { flex: 1, color: colors.text, fontSize: 15, lineHeight: 20, letterSpacing: -0.2 },
  strong: { fontWeight: "600", color: colors.ink },
  caption: { fontSize: 12, color: colors.muted, fontVariant: ["tabular-nums"] },
  dot: { width: 6.5, height: 6.5, borderRadius: 3.25, backgroundColor: colors.accent },
  blank: { flex: 1, alignItems: "center", justifyContent: "center" },
  bottom: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 8,
  },
  pill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.surfaceGrouped,
    gap: 8,
  },
  search: {
    alignItems: "center",
    justifyContent: "center",
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.surfaceGrouped,
  },
  placeholder: { fontSize: 14.5, fontWeight: "500", color: colors.secondary, flex: 1 },
  input: { flex: 1, fontSize: 14.5, color: colors.text },
  pressed: { backgroundColor: colors.surfaceGrouped },
  pressedSoft: { opacity: 0.72 },
});
