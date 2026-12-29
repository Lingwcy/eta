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
import { Button, colors, common, ListGroup, Sheet, useAction } from "../ui.tsx";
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
      <Icon size={17} strokeWidth={1.85} color={selected ? colors.ink : colors.secondary} />
      <Text numberOfLines={1} style={[styles.label, selected && styles.labelSelected]}>
        {label}
      </Text>
      {selected && <Check size={16} strokeWidth={2.2} color={colors.accent} />}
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
  const targets = state.library ? destinations(state.library, m) : [];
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
          {children ? <ListGroup>{children}</ListGroup> : null}
          {targets.length > 0 && (
            <ListGroup>
              {targets.map((target) => (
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
            </ListGroup>
          )}
          {!state.desktopName && (
            <ListGroup>
              <MenuItem
                icon={Plus}
                label={m.sidebar.newProjectLabel}
                disabled={state.status !== "connected" || state.sending}
                onPress={() => setName("")}
              />
            </ListGroup>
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
        <ListGroup>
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
        </ListGroup>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
  },
  label: { flex: 1, color: colors.text, fontSize: 15.5, letterSpacing: -0.15 },
  labelSelected: { fontWeight: "600" },
  pressed: { backgroundColor: colors.interactiveHover },
  disabled: { opacity: 0.45 },
});
