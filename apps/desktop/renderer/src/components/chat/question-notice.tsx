import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { acceptsAnswer } from "@eta/core/shared/questions";
import type { QuestionRequest, UserAnswer, UserQuestion } from "@eta/core/shared/questions";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const emptyAnswer = (question: UserQuestion): UserAnswer => ({
  questionId: question.id,
  optionIds: [],
  ...(question.initialText ? { text: question.initialText } : {}),
});

/** Round for one answer, square where several may be chosen. */
function ChoiceMark({ chosen, multiple }: { chosen: boolean; multiple?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "mt-px grid size-3.5 shrink-0 place-items-center transition-[background-color,box-shadow] duration-(--eta-duration-fast)",
        multiple ? "rounded-[4px]" : "rounded-full",
        chosen ? "bg-solid text-on-solid" : "bg-surface/75 ring-1 ring-inset ring-contrast/18",
      )}
    >
      {chosen &&
        (multiple ? (
          <Check className="mt-0! size-2.5! stroke-3!" />
        ) : (
          <span className="size-1.5 rounded-full bg-current" />
        ))}
    </span>
  );
}

function Question({
  question,
  answer,
  disabled,
  onChange,
  onChosen,
  onEnter,
}: {
  question: UserQuestion;
  answer: UserAnswer;
  disabled: boolean;
  onChange: (answer: UserAnswer) => void;
  /** The only answer this question takes has just been picked. */
  onChosen: () => void;
  onEnter: () => void;
}) {
  const invalidNumber =
    question.number && answer.text?.trim() && !acceptsAnswer(question, answer) ? true : undefined;
  const choose = (id: string) => {
    const chosen = answer.optionIds.includes(id);
    const { text: _text, ...rest } = answer;
    onChange(
      question.multiple
        ? {
            ...answer,
            optionIds: chosen
              ? answer.optionIds.filter((item) => item !== id)
              : [...answer.optionIds, id],
          }
        : { ...rest, optionIds: chosen ? [] : [id] },
    );
    if (!question.multiple && !chosen) onChosen();
  };
  const typed = Boolean(answer.text?.trim());
  const input = question.text && (
    <Input
      variant={question.options.length ? "menu" : "tonal-compact"}
      value={answer.text ?? ""}
      disabled={disabled}
      aria-label={t("chat:questionNotice.typedAnswer", { question: question.question })}
      aria-invalid={invalidNumber}
      placeholder={t(
        question.number
          ? "chat:questionNotice.enterANumber"
          : question.options.length
            ? "chat:questionNotice.otherAnswer"
            : "chat:questionNotice.typeYourAnswer",
      )}
      onChange={(event) =>
        onChange({
          ...answer,
          text: event.target.value,
          // One answer to a single choice: typed words replace the option.
          optionIds: question.multiple || !event.target.value.trim() ? answer.optionIds : [],
        })
      }
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        onEnter();
      }}
    />
  );
  return (
    <>
      <p className="px-2 pb-2 text-[13px]/5 font-medium break-words whitespace-pre-wrap text-heading">
        {question.question}
        {question.multiple && (
          <span className="font-normal text-subtle"> {t("chat:questionNotice.chooseSeveral")}</span>
        )}
      </p>
      {question.options.map((option) => {
        const chosen = answer.optionIds.includes(option.id);
        return (
          <Button
            key={option.id}
            variant="ghost"
            size="menu-option"
            selected={chosen}
            aria-pressed={chosen}
            disabled={disabled}
            onClick={() => choose(option.id)}
          >
            <ChoiceMark chosen={chosen} multiple={question.multiple} />
            <span className="min-w-0 flex-1 break-words">
              {option.label}
              {option.description && (
                <span className="block text-[11px]/4 text-secondary">{option.description}</span>
              )}
            </span>
          </Button>
        );
      })}
      {question.options.length ? (
        input && (
          <div className="flex items-center rounded-[5px] pl-2 transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.06] focus-within:bg-contrast/[0.06]">
            <ChoiceMark chosen={typed} multiple={question.multiple} />
            {input}
          </div>
        )
      ) : (
        <div className="px-2 pt-0.5 pb-1">{input}</div>
      )}
    </>
  );
}

/** Shows one question at a time, so that a long list never hides the actions below it. */
function QuestionCard({
  request,
  busy,
  onAnswer,
}: {
  request: QuestionRequest;
  busy: boolean;
  onAnswer: (id: string, answers: readonly UserAnswer[] | null) => void;
}) {
  const [answers, setAnswers] = useState(() => request.questions.map(emptyAnswer));
  const [index, setIndex] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const { questions } = request;
  const question = questions[index]!;
  const last = index === questions.length - 1;
  // Moving on needs a valid answer, so the last question is only reached with the others done.
  const accepted = acceptsAnswer(question, answers[index]);
  const canSubmit =
    questions.every((item, at) => acceptsAnswer(item, answers[at])) &&
    answers.some((answer) => answer.optionIds.length > 0 || answer.text?.trim());
  const go = (next: number) => {
    // The control just used may be about to disappear with its question.
    body.current?.focus();
    body.current?.scrollTo?.({ top: 0 });
    setIndex(next);
  };
  const advance = () => {
    if (busy) return;
    if (!last) {
      if (accepted) go(index + 1);
    } else if (canSubmit) onAnswer(request.id, answers);
  };
  const title = request.agent
    ? t("chat:questionNotice.agentAsks", { agent: request.agent })
    : t("chat:questionNotice.question");
  return (
    <section aria-label={title}>
      <ScrollAreaRoot>
        <ScrollAreaViewport
          ref={body}
          role="group"
          aria-label={question.question}
          tabIndex={-1}
          className="h-auto max-h-[min(320px,40vh)] px-1.5 pt-3 pb-1.5 outline-none"
        >
          <ScrollAreaContent gutter="overlay">
            <Question
              key={question.id}
              question={question}
              answer={answers[index]!}
              disabled={busy}
              onChange={(answer) =>
                setAnswers((current) => current.map((item, at) => (at === index ? answer : item)))
              }
              onChosen={() => {
                if (!last) go(index + 1);
              }}
              onEnter={advance}
            />
          </ScrollAreaContent>
        </ScrollAreaViewport>
        <ScrollAreaScrollbar />
      </ScrollAreaRoot>
      <div className="flex items-center gap-1.5 bg-contrast/[0.025] px-3 py-2">
        <span className="min-w-0 truncate text-[11px] text-subtle">{title}</span>
        {questions.length > 1 && (
          <span className="flex shrink-0 items-center rounded-full bg-contrast/[0.05] px-0.5 text-[11px] text-subtle tabular-nums">
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              aria-label={t("chat:questionNotice.previous")}
              disabled={busy || index === 0}
              onClick={() => go(index - 1)}
            >
              <ChevronLeft size={13} aria-hidden="true" />
            </Button>
            <span className="px-0.5">
              {index + 1} / {questions.length}
            </span>
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              aria-label={t("chat:questionNotice.next")}
              disabled={busy || last || !accepted}
              onClick={() => go(index + 1)}
            >
              <ChevronRight size={13} aria-hidden="true" />
            </Button>
          </span>
        )}
        <span className="flex-1" />
        <Button
          variant="ghost-muted"
          size="compact"
          disabled={busy}
          title={t("chat:questionNotice.skipHint")}
          onClick={() => onAnswer(request.id, null)}
        >
          {t(questions.length > 1 ? "chat:questionNotice.skipAll" : "chat:questionNotice.skip")}
        </Button>
        <Button
          variant="default"
          size="compact"
          disabled={busy || (last ? !canSubmit : !accepted)}
          onClick={advance}
        >
          {busy && <Spinner size="xs" />}
          {t(last ? "chat:questionNotice.submit" : "chat:questionNotice.next")}
        </Button>
      </div>
    </section>
  );
}

/** Questions from Eta's own agent and from local agents, answered in the same card. */
export function QuestionNotice({
  requests,
  busy,
  onAnswer,
}: {
  requests: readonly QuestionRequest[];
  busy: boolean;
  onAnswer: (id: string, answers: readonly UserAnswer[] | null) => void;
}) {
  useTranslation();
  // Agents wait independently; their requests are answered one after another.
  const request = requests[0];
  if (!request) return null;
  return (
    <div className="mx-3 -mb-4 rounded-t-2xl bg-surface-subtle/90 pb-4 text-heading">
      <QuestionCard key={request.id} request={request} busy={busy} onAnswer={onAnswer} />
    </div>
  );
}
