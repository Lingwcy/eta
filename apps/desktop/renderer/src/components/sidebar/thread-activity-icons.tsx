import { useId } from "react";
import type { ThreadActivityBadge } from "@/agent/thread-activity";

function ThinkingDots({ active }: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      data-active={active ? "true" : "false"}
      className="eta-thinking-dots text-heading"
    >
      <circle
        cx="3.5"
        cy="8"
        r="1.35"
        fill="currentColor"
        className="eta-thinking-dot"
        style={{ animationDelay: "0ms" }}
      />
      <circle
        cx="8"
        cy="8"
        r="1.35"
        fill="currentColor"
        className="eta-thinking-dot"
        style={{ animationDelay: "160ms" }}
      />
      <circle
        cx="12.5"
        cy="8"
        r="1.35"
        fill="currentColor"
        className="eta-thinking-dot"
        style={{ animationDelay: "320ms" }}
      />
    </svg>
  );
}

function WritingLines({ active }: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      data-active={active ? "true" : "false"}
      className="eta-writing-lines text-heading"
    >
      <rect
        x="2.2"
        y="3.6"
        width="11.6"
        height="1.65"
        rx="0.825"
        fill="currentColor"
        className="eta-writing-line"
        style={{ animationDelay: "0ms" }}
      />
      <rect
        x="2.2"
        y="7.15"
        width="9.4"
        height="1.65"
        rx="0.825"
        fill="currentColor"
        className="eta-writing-line"
        style={{ animationDelay: "180ms" }}
      />
      <rect
        x="2.2"
        y="10.7"
        width="6.4"
        height="1.65"
        rx="0.825"
        fill="currentColor"
        className="eta-writing-line"
        style={{ animationDelay: "360ms" }}
      />
    </svg>
  );
}

function TerminalGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-heading">
      <path
        d="M2.6 4.4 6.7 8l-4.1 3.6M8.3 11.6h5.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PythonLogo() {
  const id = useId();
  const blueId = `${id}-py-b`;
  const goldId = `${id}-py-y`;
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id={blueId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#4B8BBE" />
          <stop offset="100%" stopColor="#306998" />
        </linearGradient>
        <linearGradient id={goldId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FFE873" />
          <stop offset="100%" stopColor="#F5BD1F" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${blueId})`}
        d="M11.9 1.8C7.2 1.8 7.5 3.8 7.5 3.8v2.1h4.6v.7H5.7S2.5 6.2 2.5 11s2.8 4.7 2.8 4.7h1.6v-2.3s-.1-2.7 2.7-2.7h4.6s2.6 0 2.6-2.5V4.4S17.2 1.8 11.9 1.8Zm-2.5 1.5a.95.95 0 1 1 0 1.9.95.95 0 0 1 0-1.9Z"
      />
      <path
        fill={`url(#${goldId})`}
        d="M12.1 22.2c4.7 0 4.4-2 4.4-2v-2.1h-4.6v-.7h6.4s3.2.4 3.2-4.4-2.8-4.7-2.8-4.7h-1.6v2.3s.1 2.7-2.7 2.7H9.8s-2.6 0-2.6 2.5v3.8s-.4 2.6 4.9 2.6Zm2.5-1.5a.95.95 0 1 1 0-1.9.95.95 0 0 1 0 1.9Z"
      />
    </svg>
  );
}

function TypeScriptLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1.5" y="1.5" width="21" height="21" rx="4.5" fill="#3178C6" />
      <path
        fill="#fff"
        d="M4.6 10.6h6.6v1.85H8.95v6.8H6.85v-6.8H4.6v-1.85Zm11.05 1.65c-.85 0-1.35.33-1.35.84 0 .54.45.77 1.62 1.12 1.78.52 2.78 1.24 2.78 2.73 0 1.77-1.45 2.95-3.68 2.95-1.45 0-2.72-.45-3.48-1.15l1.02-1.56c.62.54 1.48.9 2.38.9.96 0 1.5-.38 1.5-.94 0-.54-.45-.82-1.65-1.16-1.7-.49-2.66-1.22-2.66-2.68 0-1.67 1.38-2.83 3.45-2.83 1.24 0 2.33.34 3.04.92l-.95 1.54c-.56-.42-1.26-.68-2.02-.68Z"
      />
    </svg>
  );
}

function JavaScriptLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1.5" y="1.5" width="21" height="21" rx="4.5" fill="#F0DB4F" />
      <path
        fill="#222"
        d="M9.7 10.6h2.1v5.85c0 2.08-1.12 3.35-3.22 3.35-1.08 0-1.95-.34-2.58-.95l1.02-1.56c.42.4.9.64 1.42.64.8 0 1.26-.46 1.26-1.5V10.6Zm6.95 1.65c-.82 0-1.32.33-1.32.84 0 .54.45.77 1.6 1.12 1.78.52 2.75 1.24 2.75 2.73 0 1.77-1.42 2.95-3.65 2.95-1.42 0-2.68-.45-3.44-1.15l1.02-1.56c.62.54 1.45.9 2.35.9.94 0 1.48-.38 1.48-.94 0-.54-.45-.82-1.62-1.16-1.68-.49-2.65-1.22-2.65-2.68 0-1.67 1.36-2.83 3.42-2.83 1.22 0 2.3.34 3.01.92l-.95 1.54c-.55-.42-1.24-.68-2-.68Z"
      />
    </svg>
  );
}

function ReactLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="text-[#0284C7] dark:text-[#61DAFB]">
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
      <g fill="none" stroke="currentColor" strokeWidth="1.65">
        <ellipse cx="12" cy="12" rx="10" ry="4.1" />
        <ellipse cx="12" cy="12" rx="10" ry="4.1" transform="rotate(60 12 12)" />
        <ellipse cx="12" cy="12" rx="10" ry="4.1" transform="rotate(120 12 12)" />
      </g>
    </svg>
  );
}

function RustLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="7.2" fill="none" stroke="#DE3F24" strokeWidth="3.2" />
      <g fill="#DE3F24">
        <rect x="10.6" y="1.4" width="2.8" height="3.2" rx="0.8" />
        <rect x="10.6" y="19.4" width="2.8" height="3.2" rx="0.8" />
        <rect x="1.4" y="10.6" width="3.2" height="2.8" rx="0.8" />
        <rect x="19.4" y="10.6" width="3.2" height="2.8" rx="0.8" />
        <rect x="10.6" y="1.4" width="2.8" height="3.2" rx="0.8" transform="rotate(45 12 12)" />
        <rect x="10.6" y="19.4" width="2.8" height="3.2" rx="0.8" transform="rotate(45 12 12)" />
        <rect x="1.4" y="10.6" width="3.2" height="2.8" rx="0.8" transform="rotate(45 12 12)" />
        <rect x="19.4" y="10.6" width="3.2" height="2.8" rx="0.8" transform="rotate(45 12 12)" />
      </g>
      <circle cx="12" cy="12" r="3" fill="#DE3F24" />
    </svg>
  );
}

function GoLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1.5" y="4.5" width="21" height="15" rx="7.5" fill="#00ADD8" />
      <path
        fill="#fff"
        d="M9.6 11.4h3.1v3.7c-.7.6-1.7.95-2.85.95-2.25 0-3.8-1.55-3.8-4.05s1.6-4.05 3.9-4.05c1.25 0 2.2.42 2.85 1.1l-1.15 1.25c-.45-.45-1-.7-1.65-.7-1.25 0-2.05.9-2.05 2.4s.78 2.4 2.02 2.4c.48 0 .85-.12 1.13-.33v-1.22H9.6V11.4Zm7.35-3.45c2.2 0 3.75 1.6 3.75 4.05s-1.55 4.05-3.75 4.05-3.75-1.6-3.75-4.05 1.55-4.05 3.75-4.05Zm0 1.65c-1.12 0-1.85.92-1.85 2.4s.73 2.4 1.85 2.4 1.85-.92 1.85-2.4-.73-2.4-1.85-2.4Z"
      />
    </svg>
  );
}

function GitLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect
        x="4"
        y="4"
        width="16"
        height="16"
        rx="3.5"
        transform="rotate(45 12 12)"
        fill="#F05032"
      />
      <path
        d="M9.4 7.4 11.4 9.4v6.4M11.4 9.4l3.7 3.7"
        fill="none"
        stroke="#fff"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="11.4" cy="9.4" r="1.8" fill="#fff" />
      <circle cx="11.4" cy="16" r="1.8" fill="#fff" />
      <circle cx="15.3" cy="13.2" r="1.8" fill="#fff" />
    </svg>
  );
}

function DockerLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <g fill="#2496ED">
        <rect x="5.2" y="10.1" width="2.8" height="2.5" rx="0.45" />
        <rect x="8.7" y="10.1" width="2.8" height="2.5" rx="0.45" />
        <rect x="12.2" y="10.1" width="2.8" height="2.5" rx="0.45" />
        <rect x="8.7" y="6.8" width="2.8" height="2.5" rx="0.45" />
        <rect x="12.2" y="6.8" width="2.8" height="2.5" rx="0.45" />
        <path d="M21.6 11.7c-.6-.4-1.7-.5-2.6-.2-.1-.9-.7-1.7-1.4-2.2l-.3-.2-.2.3c-.4.6-.6 1.7-.4 2.6.1.4.2.8.5 1.1-.7.4-1.8.5-2.6.5H2.6l-.1.4c-.2 1.6.1 3.3 1 4.5 1.1 1.4 2.8 2 5.2 2 4.4 0 7.7-2 9.3-5.8.8 0 2.6 0 3.6-1.7l.2-.4-.2-.9Z" />
      </g>
    </svg>
  );
}

function NodeLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#5FA04E" d="M12 1.8 21 7v10l-9 5.2L3 17V7l9-5.2Z" />
      <path
        d="M8.8 15.6V8.4l6.4 7.2V8.4"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ReadGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-strong">
      <path
        d="M1.8 8s2.3-4.1 6.2-4.1S14.2 8 14.2 8s-2.3 4.1-6.2 4.1S1.8 8 1.8 8Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="1.9" fill="currentColor" />
    </svg>
  );
}

function EditGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-strong">
      <path
        d="M10.9 2.5a1.55 1.55 0 0 1 2.2 2.2L5.7 12.1 2.5 13.1l1-3.2 7.4-7.4Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function WriteGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-strong">
      <path
        d="M4 2.2h5.2l3 3v8.6H4V2.2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M8 7.2v3.6M6.2 9h3.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-strong">
      <circle cx="7.1" cy="7.1" r="4.3" fill="none" stroke="currentColor" strokeWidth="1.65" />
      <path d="m10.4 10.4 3.2 3.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function WebGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-sky-text-500 dark:text-sky-text-300"
    >
      <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.45" />
      <ellipse
        cx="8"
        cy="8"
        rx="2.7"
        ry="5.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path d="M2.6 8h10.8" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

function WebFetchGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-sky-text-500 dark:text-sky-text-300"
    >
      <path
        d="M8 2.6v7.4M4.8 7.2 8 10.4l3.2-3.2M3.2 13h9.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ComputerGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-violet-text-500 dark:text-violet-text-400"
    >
      <rect
        x="2"
        y="2.7"
        width="12"
        height="8.2"
        rx="1.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M5.6 13.4h4.8M8 10.9v2.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function McpGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-violet-text-500 dark:text-violet-text-400"
    >
      <path
        d="M6 2.5v3M10 2.5v3M4.2 5.5h7.6v2.2a3.8 3.8 0 0 1-7.6 0V5.5ZM8 11.5v2.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SubagentGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-info-text-500 dark:text-info-text-300"
    >
      <circle cx="8" cy="3.6" r="1.7" fill="currentColor" />
      <circle cx="4.2" cy="12.2" r="1.7" fill="currentColor" />
      <circle cx="11.8" cy="12.2" r="1.7" fill="currentColor" />
      <path
        d="M8 5.3v2.1c0 .9-.7 1.4-1.6 1.8l-1.5.7M8 7.4c0 .9.7 1.4 1.6 1.8l1.5.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ScheduleGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-strong">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.55" />
      <path
        d="M8 5v3.2l2.1 1.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ApprovalGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-warning-text-600 dark:text-warning-text-400"
    >
      <path d="M8 3.2v5.4" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
      <circle cx="8" cy="11.9" r="1.25" fill="currentColor" />
    </svg>
  );
}

function CompactingGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-strong">
      <path
        d="M8 2.2v4.3M5.7 4.4 8 6.6l2.3-2.2M8 13.8V9.5M5.7 11.6 8 9.4l2.3 2.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function BracesGlyph({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={className}>
      <path
        d="M5.8 3.2c-1 0-1.5.6-1.5 1.5v1.6c0 .9-.5 1.7-1.3 1.7.8 0 1.3.8 1.3 1.7v1.6c0 .9.5 1.5 1.5 1.5M10.2 3.2c1 0 1.5.6 1.5 1.5v1.6c0 .9.5 1.7 1.3 1.7-.8 0-1.3.8-1.3 1.7v1.6c0 .9-.5 1.5-1.5 1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CodeGlyph({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={className}>
      <path
        d="M5.5 4.4 2.2 8l3.3 3.6M10.5 4.4 13.8 8l-3.3 3.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function MarkdownGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-strong">
      <path
        d="M2.4 11.4V4.6l3 3.4 3-3.4v6.8M12 4.8v6.2M10.1 9.1 12 11l1.9-1.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ImageGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="text-danger-text-500 dark:text-danger-text-400"
    >
      <rect
        x="2.2"
        y="2.8"
        width="11.6"
        height="10.4"
        rx="1.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle cx="5.7" cy="6.2" r="1.1" fill="currentColor" />
      <path
        d="m3.4 11.8 3.2-3.1 2.2 2 1.7-1.6 2.1 2.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ToolGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="text-strong">
      <path
        d="M10.2 3.1a3.2 3.2 0 0 0-3.7 4.4L3 11a1.4 1.4 0 1 0 2 2l3.5-3.5a3.2 3.2 0 0 0 4.4-3.7l-1.9 1.9-1.8-.5-.5-1.8 1.5-2.3Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Pixel-fitted center glyph rendered inside the sidebar thread activity ring. */
export function ThreadActivityGlyph({
  badge,
  active = true,
}: {
  badge: ThreadActivityBadge;
  active?: boolean;
}) {
  switch (badge) {
    case "thinking":
      return <ThinkingDots active={active} />;
    case "writing":
      return <WritingLines active={active} />;
    case "bash":
      return <TerminalGlyph />;
    case "python":
      return <PythonLogo />;
    case "typescript":
      return <TypeScriptLogo />;
    case "javascript":
      return <JavaScriptLogo />;
    case "react":
      return <ReactLogo />;
    case "rust":
      return <RustLogo />;
    case "go":
      return <GoLogo />;
    case "git":
      return <GitLogo />;
    case "docker":
      return <DockerLogo />;
    case "node":
      return <NodeLogo />;
    case "read":
      return <ReadGlyph />;
    case "edit":
      return <EditGlyph />;
    case "write":
      return <WriteGlyph />;
    case "search":
      return <SearchGlyph />;
    case "web":
      return <WebGlyph />;
    case "web_fetch":
      return <WebFetchGlyph />;
    case "computer":
      return <ComputerGlyph />;
    case "mcp":
      return <McpGlyph />;
    case "subagent":
      return <SubagentGlyph />;
    case "schedule":
      return <ScheduleGlyph />;
    case "question":
    case "approval":
      return <ApprovalGlyph />;
    case "compacting":
      return <CompactingGlyph />;
    case "json":
      return <BracesGlyph className="text-warning-text-600 dark:text-warning-text-300" />;
    case "css":
      return <BracesGlyph className="text-violet-text-500 dark:text-violet-text-400" />;
    case "markdown":
      return <MarkdownGlyph />;
    case "html":
      return <CodeGlyph className="text-caution-text-600" />;
    case "image":
      return <ImageGlyph />;
    case "tool":
      return <ToolGlyph />;
  }
}
