import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { pickedImage } from "../images.ts";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import {
  ArrowDown,
  ChevronDown,
  ChevronLeft,
  Folder,
  EllipsisVertical,
  X,
} from "lucide-react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobile, useUpdater } from "../provider.tsx";
import { destinations } from "./library-model.ts";
import { groupFor } from "../bot/contracts.ts";
import { draftKey } from "../bot/store.ts";
import {
  buildToolIndex,
  conversationTurns,
  isWaitingForReply,
  taskLabel,
  type ConversationTurn,
} from "../conversation.ts";
import { MessageView } from "../components/message.tsx";
import { WaitingDots } from "../components/waiting-dots.tsx";
import { Approvals } from "../components/approvals.tsx";
import { getMessages, useI18n } from "../i18n/index.ts";
import {
  ChatEmptyState,
  ConnectionBanner,
  ErrorStrip,
  PendingNotice,
  TaskStatus,
  taskTone,
} from "../components/chat-status.tsx";
import { ConfigurationSheet } from "../components/configuration.tsx";
import { ComposerInput } from "../components/composer-input.tsx";
import { DestinationMenu, ThreadMenu } from "../components/conversation-menu.tsx";
import { DraftGlow, EtaMark } from "../components/eta-mark.tsx";
import { ToolProgress } from "../components/tool-progress.tsx";
import { BrandSplash } from "../components/splash.tsx";
import { UpdateBanner } from "../components/update-banner.tsx";
import { FadeSlideIn } from "../motion.tsx";
import { Button, colors, common, IconButton, useAction } from "../ui.tsx";
import { SettingsScreen } from "./settings.tsx";

export function ChatScreen() {
  const { state, store } = useMobile();
  const { updater, update } = useUpdater();
  const { m } = useI18n();
  const router = useRouter();
  const [menu, setMenu] = useState<"workspace" | "thread">();
  const [configuration, setConfiguration] = useState(false);
  const [away, setAway] = useState(false);
  const [pickingImages, setPickingImages] = useState(false);
  const [imageError, setImageError] = useState<string>();
  const mounted = useRef(true);
  const pickerBusy = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setImageError(undefined);
  }, [state.url, state.threadId, state.workspaceId]);
  const selectImages = async () => {
    if (pickerBusy.current) return;
    const owner = store.captureImageDraft();
    pickerBusy.current = true;
    setPickingImages(true);
    setImageError(undefined);
    try {
      // The system photo picker grants access only to selected photos; no broad library permission.
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        selectionLimit: 4,
        base64: true,
        quality: 0.8,
      });
      if (!mounted.current || !owner.isCurrent() || result.canceled) return;
      owner.add(result.assets.map(pickedImage));
    } catch (error) {
      if (mounted.current && owner.isCurrent())
        setImageError(error instanceof Error ? error.message : getMessages().chat.imagePickFailed);
    } finally {
      pickerBusy.current = false;
      if (mounted.current) setPickingImages(false);
    }
  };
  const { busy, run } = useAction();
  const { busy: stopping, run: stop } = useAction();

  const atBottom = useRef(true);
  const list = useRef<FlatList<ConversationTurn>>(null);
  const snapshot = state.thread?.snapshot;
  const turns = useMemo(
    () =>
      snapshot
        ? conversationTurns(
            snapshot,
            state.submittedInputs.filter((input) => input.threadId === state.threadId),
          )
        : [],
    [snapshot, state.submittedInputs, state.threadId],
  );
  const tools = useMemo(() => (snapshot ? buildToolIndex(snapshot) : undefined), [snapshot]);
  const keyExtractor = useCallback(
    (turn: ConversationTurn) => `${state.threadId ?? "draft"}:${turn.id}`,
    [state.threadId],
  );
  const renderTurn = useCallback(
    ({ item }: { item: ConversationTurn }) =>
      snapshot && tools ? (
        item.role === "assistant" ? (
          <MessageView messages={item.messages} snapshot={snapshot} tools={tools} />
        ) : (
          <MessageView message={item.message} snapshot={snapshot} tools={tools} />
        )
      ) : null,
    [snapshot, tools],
  );
  const handleScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const near =
      nativeEvent.contentSize.height -
        nativeEvent.layoutMeasurement.height -
        nativeEvent.contentOffset.y <
      60;
    if (atBottom.current !== near) {
      atBottom.current = near;
      setAway(!near);
    }
  }, []);
  const keepAtBottom = useCallback(() => {
    if (atBottom.current) list.current?.scrollToEnd({ animated: false });
  }, []);
  const listContentStyle = useMemo(
    () => (turns.length ? styles.messages : [styles.messages, styles.emptyList]),
    [turns.length],
  );
  const progress = useMemo(
    () =>
      snapshot && tools ? (
        <ToolProgress key={state.threadId} turns={turns} tools={tools} snapshot={snapshot} />
      ) : undefined,
    [snapshot, tools, turns, state.threadId],
  );
  const waitingForReply = isWaitingForReply(snapshot, turns);
  const workspace = state.library?.workspaces.find((value) => value.id === state.workspaceId);
  const group =
    state.desktopName && state.library
      ? groupFor(state.library, state.workspaceId, state.thread?.thread)
      : state.workspaceId;
  const targets = useMemo(
    () => (state.library ? destinations(state.library, m) : []),
    [state.library, m],
  );
  const project = targets.find((target) => target.id === group);
  const model = state.library?.models.find(
    (value) =>
      value.id === state.configuration?.modelId && value.provider === state.configuration?.provider,
  );
  const draft = state.drafts[draftKey(state)] ?? "";
  const images = state.draftImages[draftKey(state)] ?? [];
  const connected = state.status === "connected";
  const running = !!snapshot?.operation;
  const allowed = connected && !busy && !stopping && !state.sending && !state.opening;
  useEffect(() => {
    atBottom.current = true;
    setAway(false);
  }, [state.threadId]);

  if (state.status === "loading")
    return (
      <SafeAreaView style={[common.screen, styles.loading]}>
        <BrandSplash label={m.splash.loadingConnection} />
      </SafeAreaView>
    );
  if (!state.url) return <SettingsScreen onboarding />;

  const statusText = taskLabel(snapshot);
  const statusTone = taskTone(snapshot);
  const showTaskStatus =
    Boolean(statusText) &&
    statusTone !== "done" &&
    !(statusTone === "running" && statusText === m.conversation.running);

  const footer = (
    <>
      {waitingForReply && (
        <View style={styles.waitingRow}>
          <WaitingDots />
        </View>
      )}
      {snapshot && <Approvals snapshot={snapshot} />}
      {showTaskStatus && <TaskStatus label={statusText} tone={statusTone} />}
      {snapshot?.sandbox && !snapshot.sandbox.available && (
        <ErrorStrip message={snapshot.sandbox.reason ?? m.chat.sandboxUnavailable} />
      )}
      {snapshot?.recoveryRequired && (
        <View style={styles.inlineAction}>
          <Button
            compact
            secondary
            disabled={!allowed || !!snapshot.blockedReason}
            onPress={() => {
              void run(() => store.control("resume"));
            }}
          >
            {m.chat.resumeTask}
          </Button>
        </View>
      )}
      {!!state.thread?.thread.archivedAt && (
        <View style={styles.inlineAction}>
          <Button
            compact
            secondary
            disabled={!allowed}
            onPress={() => {
              void run(() => store.metadata(state.threadId!, { archived: false }));
            }}
          >
            {m.chat.unarchive}
          </Button>
        </View>
      )}
    </>
  );

  const fresh = !state.threadId;
  const hour = new Date().getHours();
  const greeting =
    hour < 5 || hour >= 18
      ? m.navigation.evening
      : hour < 12
        ? m.navigation.morning
        : m.navigation.afternoon;
  const close = () => setMenu(undefined);
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));
  const current =
    state.thread?.thread ?? state.library?.threads.find((thread) => thread.id === state.threadId);
  return (
    <SafeAreaView style={common.screen}>
      {fresh && (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <DraftGlow />
        </View>
      )}
      <KeyboardAvoidingView
        style={styles.layout}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <View style={[styles.header, !fresh && styles.headerBorder]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={fresh ? m.common.close : m.chat.openSidebarLabel}
            style={({ pressed }) => [styles.circle, pressed && styles.pressedSoft]}
            hitSlop={6}
            onPress={back}
          >
            {fresh ? (
              <X size={16} strokeWidth={2} color={colors.ink} />
            ) : (
              <ChevronLeft size={19} strokeWidth={2} color={colors.ink} />
            )}
          </Pressable>
          {!fresh && (
            <>
              <View style={styles.title}>
                <Text numberOfLines={1} style={styles.titleText}>
                  {current?.title || m.sidebar.untitledThread}
                </Text>
                {project && (
                  <Text numberOfLines={1} style={styles.project}>
                    {project.name}
                  </Text>
                )}
              </View>
              {current && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={m.sidebar.manageThreadLabel(current.title)}
                  hitSlop={6}
                  onPress={() => setMenu("thread")}
                  style={({ pressed }) => [styles.circle, pressed && styles.pressedSoft]}
                >
                  <EllipsisVertical size={16} strokeWidth={2} color={colors.ink} />
                </Pressable>
              )}
            </>
          )}
        </View>
        {state.status !== "connected" && (
          <ConnectionBanner
            reconnecting={state.status === "reconnecting"}
            message={state.error}
            url={state.url}
            busy={busy}
            onReconnect={() => {
              void run(() => store.reconnect());
            }}
            onSettings={() => router.push("/settings")}
          />
        )}
        {connected && state.error && <ErrorStrip message={state.error} />}
        <UpdateBanner update={update} updater={updater} />
        <View style={styles.transcript}>
          <FlatList
            ref={list}
            style={styles.list}
            data={turns}
            keyExtractor={keyExtractor}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            contentContainerStyle={listContentStyle}
            renderItem={renderTurn}
            initialNumToRender={12}
            maxToRenderPerBatch={8}
            windowSize={7}
            onScroll={handleScroll}
            scrollEventThrottle={100}
            onContentSizeChange={keepAtBottom}
            onLayout={keepAtBottom}
            ListEmptyComponent={
              fresh ? (
                <View style={styles.welcome}>
                  <EtaMark size={74} />
                  <Text style={styles.greeting}>{greeting}</Text>
                  <Text style={styles.prompt}>
                    {!state.library?.models.length ? m.chat.noModelsHint : m.navigation.prompt}
                  </Text>
                </View>
              ) : (
                <ChatEmptyState
                  title={
                    state.opening
                      ? m.chat.loadingThreadTitle
                      : state.thread
                        ? m.chat.newThreadTitle
                        : m.chat.unloadedThreadTitle
                  }
                  hint={state.thread ? m.chat.readyThreadHint : m.chat.unloadedThreadHint}
                >
                  {!state.thread && !state.opening && (
                    <Button
                      compact
                      secondary
                      disabled={!connected || busy}
                      onPress={() => void run(() => store.open(state.threadId!))}
                    >
                      {m.chat.reloadThread}
                    </Button>
                  )}
                </ChatEmptyState>
              )
            }
            ListFooterComponent={footer}
          />
          {away && (
            <FadeSlideIn offset={10} duration={160} style={styles.jump}>
              <IconButton
                icon={ArrowDown}
                size={18}
                label={m.chat.scrollBottomLabel}
                onPress={() => {
                  atBottom.current = true;
                  setAway(false);
                  list.current?.scrollToEnd({ animated: true });
                }}
              />
            </FadeSlideIn>
          )}
        </View>
        {state.pending && !state.sending && (
          <PendingNotice
            sending={state.sending}
            prompt={state.pending.prompt}
            imageCount={state.pending.images?.length}
            busy={busy}
            connected={connected}
            onRetry={() => {
              void run(() => store.retrySend());
            }}
          />
        )}
        <View style={styles.composerArea}>
          {imageError && <ErrorStrip message={imageError} />}
          {fresh && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={m.chat.selectProjectOrThreadLabel}
              style={styles.destination}
              disabled={state.sending || !!state.pending}
              onPress={() => setMenu("workspace")}
            >
              <Folder size={15} color={colors.muted} />
              <Text numberOfLines={1} style={styles.destinationTitle}>
                {project?.name ?? m.chat.selectProjectFallback}
              </Text>
              <ChevronDown size={14} color={colors.muted} />
            </Pressable>
          )}
          <ComposerInput
            compact={!fresh}
            progress={progress}
            images={images}
            onAddImages={() => {
              void selectImages();
            }}
            onRemoveImage={(id) => store.removeImage(id)}
            pickingImages={pickingImages}
            value={draft}
            onChangeText={(value) => store.setDraft(value)}
            onSubmit={() => {
              void run(() => store.send());
            }}
            allowSubmitWhileRunning={snapshot?.inputQueueSupported === true}
            onStop={() => {
              void stop(() => store.control("stop"));
            }}
            onOpenConfiguration={() => setConfiguration(true)}
            running={running}
            canStop={
              connected && !state.opening && !stopping && snapshot?.operation?.status !== "aborting"
            }
            canSend={
              allowed &&
              !state.pending &&
              !pickingImages &&
              Boolean(draft.trim() || images.length) &&
              Boolean(workspace) &&
              Boolean(model) &&
              !state.thread?.thread.archivedAt &&
              snapshot?.operation?.status !== "aborting" &&
              (!running || snapshot?.inputQueueSupported === true) &&
              !snapshot?.recoveryRequired &&
              !snapshot?.blockedReason &&
              !snapshot?.faulted
            }
            disabled={!connected || state.opening || !!state.pending}
            modelName={model?.name}
            modelProvider={model?.provider ?? state.configuration?.provider}
            thinkingLevel={state.configuration?.thinkingLevel}
            thinkingLevelLabel={
              state.configuration
                ? m.configuration.thinkingLevels[state.configuration.thinkingLevel]
                : undefined
            }
            sandboxMode={
              state.configuration?.sandboxMode ?? snapshot?.sandbox?.mode ?? "danger-full-access"
            }
            sandboxModeLabel={
              m.configuration.sandboxModes[
                state.configuration?.sandboxMode ?? snapshot?.sandbox?.mode ?? "danger-full-access"
              ]
            }
            onToggleSandbox={() => {
              const currentConfig = state.configuration;
              if (!currentConfig) {
                setConfiguration(true);
                return;
              }
              const allowed = snapshot?.sandbox?.allowedModes ??
                state.library?.allowedSandboxModes ?? [
                  "danger-full-access",
                  "workspace-write",
                  "read-only",
                ];
              if (allowed.length <= 1) {
                setConfiguration(true);
                return;
              }
              const currentMode =
                currentConfig.sandboxMode ?? snapshot?.sandbox?.mode ?? "danger-full-access";
              const index = allowed.indexOf(currentMode);
              const nextMode = allowed[(index + 1) % allowed.length]!;
              void run(() => store.configure({ ...currentConfig, sandboxMode: nextMode }));
            }}
            placeholder={
              state.status !== "connected"
                ? m.chat.disconnectedPlaceholder
                : running
                  ? m.chat.runningPlaceholder
                  : fresh
                    ? m.navigation.start
                    : m.navigation.ask
            }
            contextTokens={state.thread?.contextTokens}
          />
        </View>
      </KeyboardAvoidingView>
      {menu === "workspace" && fresh && (
        <DestinationMenu close={close} selected={group} choose={(id) => store.newThread(id)} />
      )}
      {menu === "thread" && current && (
        <ThreadMenu thread={current} close={close} newChat={() => store.newThread()} />
      )}

      {configuration && state.configuration && (
        <ConfigurationSheet
          configuration={state.configuration}
          onClose={() => setConfiguration(false)}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  loading: { justifyContent: "center", alignItems: "center" },
  layout: { flex: 1, maxWidth: 760, width: "100%", alignSelf: "center" },
  header: {
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    gap: 10,
  },
  headerBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderHairline,
  },
  circle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  pressedSoft: { opacity: 0.72 },
  title: { flex: 1, minWidth: 0, justifyContent: "center" },
  titleText: {
    fontSize: 15.5,
    lineHeight: 20,
    fontWeight: "600",
    letterSpacing: -0.25,
    color: colors.ink,
  },
  project: { fontSize: 12, lineHeight: 16, color: colors.muted },
  welcome: { flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 28 },
  greeting: {
    fontSize: 28,
    lineHeight: 36,
    letterSpacing: -0.7,
    fontWeight: "600",
    color: colors.ink,
    marginTop: 14,
  },
  prompt: { color: colors.muted, fontSize: 15, lineHeight: 22, marginTop: 6, textAlign: "center" },
  destination: {
    alignSelf: "flex-start",
    maxWidth: "95%",
    minHeight: 30,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 15,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: colors.surfaceGrouped,
    marginBottom: 10,
  },
  destinationTitle: { fontSize: 13, fontWeight: "500", color: colors.secondary, flexShrink: 1 },
  transcript: { flex: 1, minHeight: 0 },
  list: { flex: 1 },
  messages: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 20,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
  emptyList: { flexGrow: 1 },
  waitingRow: {
    marginBottom: 12,
  },
  inlineAction: { alignItems: "flex-start", marginVertical: 8 },
  jump: {
    position: "absolute",
    bottom: 14,
    right: 16,
    borderRadius: 20,
    ...Platform.select({
      ios: {
        shadowColor: "#000000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 8,
      },
      android: {
        elevation: 3,
      },
    }),
  },
  composerArea: {
    paddingHorizontal: 15,
    paddingTop: 4,
    paddingBottom: 6,
    maxWidth: 760,
    width: "100%",
    alignSelf: "center",
  },
});
