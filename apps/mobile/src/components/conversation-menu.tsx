import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput } from "react-native";
import {
  Archive,
  Check,
  Cloud,
  Pencil,
  Plus,
  SquarePen,
  type LucideIcon,
} from "lucide-react-native";
import { useMobile } from "../provider.tsx";
import { useI18n } from "../i18n/index.ts";
import { Button, colors, common, Sheet, useAction } from "../ui.tsx";
import type { BotThread } from "../bot/contracts.ts";
import { destinations } from "../screens/library-model.ts";

export function MenuItem({
  icon: Icon,
  label,
  selected,
  onPress,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  selected?: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed, disabled && styles.disabled]}
    >
      <Icon size={18} color={colors.secondary} />
      <Text numberOfLines={1} style={styles.label}>
        {label}
      </Text>
      {selected && <Check size={17} color={colors.text} />}
    </Pressable>
  );
}

export function DestinationMenu({
  selected,
  choose,
  close,
  children,
  onCreate,
}: {
  selected?: string;
  choose: (id: string) => void;
  close: () => void;
  children?: ReactNode;
  onCreate?: () => void;
}) {
  const { state, store } = useMobile();
  const { m } = useI18n();
  const [name, setName] = useState<string>();
  const { busy, run } = useAction();
  const submit = () => {
    if (!name?.trim()) return;
    void run(async () => {
      await store.createProject(name.trim());
      close();
      onCreate?.();
    });
  };
  return (
    <Sheet
      visible
      title={name === undefined ? m.sidebar.projects : m.sidebar.newProjectTitle}
      onClose={close}
    >
      {name !== undefined ? (
        <>
          <TextInput
            style={common.field}
            autoFocus
            value={name}
            onChangeText={setName}
            accessibilityLabel={m.sidebar.projectNameLabel}
            placeholder={m.sidebar.projectNamePlaceholder}
            placeholderTextColor={colors.caption}
            onSubmitEditing={submit}
          />
          <Button onPress={submit} disabled={!name.trim() || busy}>
            {m.common.save}
          </Button>
        </>
      ) : (
        <>
          {children}
          {state.library &&
            destinations(state.library, m).map((target) => (
              <MenuItem
                key={target.id}
                icon={Cloud}
                label={target.name}
                selected={selected === target.id}
                onPress={() => {
                  close();
                  choose(target.id);
                }}
              />
            ))}
          {!state.desktopName && (
            <MenuItem
              icon={Plus}
              label={m.sidebar.newProjectLabel}
              disabled={state.status !== "connected" || state.sending}
              onPress={() => setName("")}
            />
          )}
        </>
      )}
    </Sheet>
  );
}

export function ThreadMenu({
  thread,
  close,
  newChat,
}: {
  thread: BotThread;
  close: () => void;
  newChat: () => void;
}) {
  const { state, store } = useMobile();
  const { m } = useI18n();
  const [title, setTitle] = useState<string>();
  const { busy, run } = useAction();
  const blocked = busy || state.status !== "connected" || state.sending;
  const save = () => {
    if (!title?.trim() || blocked) return;
    void run(async () => {
      await store.metadata(thread.id, { title: title.trim() });
      close();
    });
  };
  return (
    <Sheet
      visible
      title={
        title === undefined ? thread.title || m.sidebar.untitledThread : m.sidebar.renameThreadTitle
      }
      onClose={close}
    >
      {title !== undefined ? (
        <>
          <TextInput
            autoFocus
            style={common.field}
            value={title}
            onChangeText={setTitle}
            onSubmitEditing={save}
            accessibilityLabel={m.sidebar.threadNameLabel}
            placeholder={m.sidebar.threadNamePlaceholder}
            placeholderTextColor={colors.caption}
          />
          <Button disabled={blocked || !title.trim()} onPress={save}>
            {m.common.save}
          </Button>
        </>
      ) : (
        <>
          <MenuItem
            icon={SquarePen}
            label={m.sidebar.newChat}
            onPress={() => {
              close();
              newChat();
            }}
            disabled={blocked}
          />
          <MenuItem
            icon={Pencil}
            label={m.sidebar.rename}
            onPress={() => setTitle(thread.title)}
            disabled={blocked}
          />
          <MenuItem
            icon={Archive}
            label={thread.archivedAt ? m.sidebar.unarchiveThread : m.sidebar.archiveThread}
            disabled={blocked}
            onPress={() =>
              void run(async () => {
                await store.metadata(thread.id, { archived: !thread.archivedAt });
                close();
              })
            }
          />
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 8,
    borderRadius: 14,
  },
  label: { flex: 1, color: colors.text, fontSize: 16 },
  pressed: { backgroundColor: colors.soft },
  disabled: { opacity: 0.45 },
});
