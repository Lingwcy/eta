import type { MarkdownInstance } from "astro";
import type { Locale } from "./site";

export const docsCopy = {
  en: {
    title: "Engineering notes",
    description: "Technical concepts and implementation notes from building Eta.",
    overview: "Overview",
    index: "Articles",
    search: "Search docs",
    noResults: "No articles found",
    contents: "On this page",
    copy: "Copy Markdown",
    copied: "Copied",
    failed: "Couldn't copy",
    light: "Switch to light mode",
    dark: "Switch to dark mode",
    sidebar: "Sidebar",
    concepts: "Core concepts",
    implementation: "Implementation",
  },
  zh: {
    title: "技术笔记",
    description: "关于 Eta 的技术概念与实现细节。",
    overview: "概览",
    index: "文章目录",
    search: "搜索文档",
    noResults: "未找到相关文章",
    contents: "本页目录",
    copy: "复制 Markdown",
    copied: "已复制",
    failed: "复制失败",
    light: "切换到浅色模式",
    dark: "切换到深色模式",
    sidebar: "侧边栏",
    concepts: "核心概念",
    implementation: "技术实现",
  },
};

// Matching docs/{en,zh}/slug.md filenames link translations. `section` groups the sidebar.
type Article = MarkdownInstance<{
  title?: string;
  section?: string;
  description?: string;
  order?: number;
}>;
const files = import.meta.glob<Article>("./docs/{en,zh}/*.md", { eager: true });

export function docsRoot(locale: Locale) {
  return locale === "zh" ? "/zh/docs/" : "/docs/";
}

function collectDocs(locale: Locale) {
  const prefix = `./docs/${locale}/`;
  const t = docsCopy[locale];
  const zh = locale === "zh";
  const pages = Object.entries(files)
    .filter(([path]) => path.startsWith(prefix))
    .map(([path, article]) => {
      const slug = path.slice(prefix.length, -3);
      const {
        title = slug,
        section = t.concepts,
        order = Number.POSITIVE_INFINITY,
      } = article.frontmatter;
      return { slug, title, section, order, article };
    })
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug))
    .map(({ order: _order, ...page }) => page);

  // Navigation only. The first real article replaces the empty layout for its locale.
  const outline = [
    { slug: "agent-loop", title: zh ? "智能体运行循环" : "Agent loop", section: t.concepts },
    { slug: "context", title: zh ? "上下文与记忆" : "Context and memory", section: t.concepts },
    { slug: "tools", title: zh ? "工具调用" : "Tool calls", section: t.concepts },
    { slug: "sessions", title: zh ? "会话存储" : "Session storage", section: t.implementation },
    { slug: "streaming", title: zh ? "流式响应" : "Streaming", section: t.implementation },
    { slug: "scheduling", title: zh ? "任务调度" : "Scheduling", section: t.implementation },
  ];
  const posts = (
    pages.length ? pages : outline.map((item) => ({ ...item, article: undefined }))
  ).map((item) => ({ ...item, href: `${docsRoot(locale)}${encodeURIComponent(item.slug)}/` }));
  const sections = [...new Set(posts.map(({ section }) => section))].map((title, i) => ({
    title,
    id: `section-${i + 1}`,
    posts: posts.filter((post) => post.section === title),
  }));
  return { posts, sections, preview: !pages.length };
}

export const docs = { en: collectDocs("en"), zh: collectDocs("zh") };

export function docsPaths(locale: Locale) {
  return [undefined, ...docs[locale].posts.map(({ slug }) => slug)].map((slug) => ({
    params: { slug },
  }));
}
