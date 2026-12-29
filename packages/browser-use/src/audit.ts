/**
 * Runs in the page and returns findings a developer can act on. It reads the rendered page only, so
 * a clean result does not prove that the page is accessible.
 */
export const AUDIT_SOURCE = `async (maxPerRule) => {
  const findings = new Map();
  const describe = (element) => {
    const id = element.id ? "#" + element.id : "";
    const classes = typeof element.className === "string" && !id ? element.className.trim().split(/\\s+/).slice(0, 2).filter(Boolean).map((c) => "." + c).join("") : "";
    const label = (element.getAttribute("aria-label") || element.textContent || element.getAttribute("src") || element.getAttribute("name") || "").trim().replace(/\\s+/g, " ").slice(0, 60);
    return element.tagName.toLowerCase() + id + classes + (label ? " “" + label + "”" : "");
  };
  const report = (area, rule, message, element, detail) => {
    const entry = findings.get(rule) ?? { area, rule, message, count: 0, examples: [] };
    entry.count++;
    if (element && entry.examples.length < maxPerRule) entry.examples.push(describe(element) + (detail ? " — " + detail : ""));
    findings.set(rule, entry);
  };
  const all = (selector) => [...document.querySelectorAll(selector)];
  const visible = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !element.closest("[aria-hidden=true]");
  const text = (value) => (value ?? "").trim();
  const named = (element) => {
    const by = text(element.getAttribute("aria-labelledby")).split(/\\s+/).some((id) => id && text(document.getElementById(id)?.textContent));
    return Boolean(by || text(element.getAttribute("aria-label")) || text(element.getAttribute("title")) || text(element.textContent) ||
      [...element.querySelectorAll("img[alt],svg title,[aria-label]")].some((child) => text(child.getAttribute("alt") ?? child.getAttribute("aria-label") ?? child.textContent)));
  };

  if (!text(document.documentElement.lang)) report("accessibility", "html-lang", "The html element has no lang attribute.");
  if (!text(document.title)) report("seo", "title", "The document has no title.");
  if (!text(document.querySelector("meta[name=description]")?.content)) report("seo", "meta-description", "There is no meta description.");
  const viewport = document.querySelector("meta[name=viewport]");
  if (!viewport) report("mobile", "viewport", "There is no viewport meta tag; phones show the desktop layout.");
  else if (/user-scalable\\s*=\\s*(no|0)|maximum-scale\\s*=\\s*1(\\.0*)?\\b/.test(viewport.content)) report("accessibility", "zoom", "The viewport meta tag prevents zooming.");
  if (document.compatMode !== "CSS1Compat") report("best-practices", "doctype", "The page has no doctype and renders in quirks mode.");
  if (/(^|,)\\s*(noindex|none)\\b/i.test(document.querySelector("meta[name=robots]")?.content ?? "")) report("seo", "noindex", "The page asks search engines not to index it.");

  for (const image of all("img")) {
    if (!image.hasAttribute("alt") && !["presentation", "none"].includes(image.getAttribute("role")) && visible(image)) report("accessibility", "image-alt", "Images need an alt attribute; use an empty one for decoration.", image);
    if (image.complete && image.currentSrc && !image.naturalWidth) report("best-practices", "broken-image", "Images failed to load.", image);
  }
  for (const control of all("button,a[href],[role=button],[role=link]")) if (visible(control) && !named(control)) report("accessibility", "control-name", "Buttons and links need a name that a screen reader can say.", control);
  for (const field of all("input:not([type=hidden],[type=submit],[type=button],[type=reset],[type=image]),select,textarea"))
    if (visible(field) && !field.labels?.length && !text(field.getAttribute("aria-label")) && !text(field.getAttribute("aria-labelledby")) && !text(field.title)) report("accessibility", "field-label", "Form fields need a label; a placeholder is not one.", field);
  const ids = new Map();
  for (const element of all("[id]")) ids.set(element.id, (ids.get(element.id) ?? 0) + 1);
  for (const [id, times] of ids) if (id && times > 1) report("accessibility", "duplicate-id", "IDs must be unique.", document.getElementById(id), times + " times");
  let level = 0;
  for (const heading of all("h1,h2,h3,h4,h5,h6").filter(visible)) {
    const next = Number(heading.tagName[1]);
    if (level && next > level + 1) report("accessibility", "heading-order", "Heading levels should not skip.", heading, "h" + level + " to h" + next);
    level = next;
  }
  if (!all("h1").some(visible)) report("seo", "h1", "The page has no visible h1.");
  for (const element of all("[tabindex]")) if (element.tabIndex > 0) report("accessibility", "tabindex", "A positive tabindex breaks the natural focus order.", element);
  for (const link of all("a[target=_blank]")) if (/\\bopener\\b/.test(link.rel) && !/noopener/.test(link.rel)) report("best-practices", "opener", "Links that keep window.opener expose this page to the target.", link);
  if (location.protocol === "https:") for (const element of all("img[src^='http:'],script[src^='http:'],link[href^='http:'],iframe[src^='http:']")) report("best-practices", "mixed-content", "An https page loads content over http.", element);

  const parse = (value) => { const match = /^rgba?\\(([^)]+)\\)$/.exec(value); if (!match) return; const [r, g, b, a = 1] = match[1].split(/[\\s,/]+/).filter(Boolean).map(Number); return [r, g, b, a]; };
  const luminance = (color) => { const [r, g, b] = color.map((c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const background = (element) => {
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      // Pictures, gradients and translucency need the real pixels; they are not judged.
      if (style.backgroundImage !== "none" || Number(style.opacity) < 1 || style.backdropFilter !== "none" && style.backdropFilter) return;
      const color = parse(style.backgroundColor);
      if (!color) return;
      if (color[3] === 1) return color;
      if (color[3] > 0) return;
    }
    return [255, 255, 255, 1];
  };
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let count = 0; count < 4000 && walker.nextNode(); count++) {
    const element = walker.currentNode.parentElement;
    if (!element || seen.has(element) || !text(walker.currentNode.data) || ["SCRIPT", "STYLE", "NOSCRIPT", "TITLE", "OPTION"].includes(element.tagName)) continue;
    seen.add(element);
    if (!visible(element) || element.closest("[disabled],[aria-disabled=true]")) continue;
    const style = getComputedStyle(element);
    const color = parse(style.color);
    const behind = color?.[3] === 1 && background(element);
    if (!behind) continue;
    const [light, dark] = [luminance(color.slice(0, 3)), luminance(behind.slice(0, 3))].sort((a, b) => b - a);
    const ratio = (light + 0.05) / (dark + 0.05);
    const size = parseFloat(style.fontSize);
    const needed = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    if (ratio < needed) report("accessibility", "contrast", "Text needs more contrast with its background.", element, ratio.toFixed(2) + ":1, needs " + needed + ":1");
  }
  if (matchMedia("(pointer: coarse)").matches || innerWidth < 600)
    for (const target of all("button,a[href],input:not([type=hidden]),select,[role=button]")) {
      const { width, height } = target.getBoundingClientRect();
      if (width && height && (width < 24 || height < 24) && getComputedStyle(target).display !== "inline" && visible(target)) report("mobile", "tap-target", "Touch targets should be at least 24×24 px.", target, Math.round(width) + "×" + Math.round(height));
    }
  const page = document.scrollingElement;
  if (page && page.scrollWidth > page.clientWidth + 1) {
    report("mobile", "horizontal-overflow", "The page is wider than the window and scrolls sideways.");
    const entry = findings.get("horizontal-overflow");
    for (const element of all("body *")) {
      if (entry.examples.length >= maxPerRule) break;
      const { right, width } = element.getBoundingClientRect();
      if (width && right + scrollX > page.clientWidth + 1 && !(element.parentElement && element.parentElement !== document.body && element.parentElement.getBoundingClientRect().right + scrollX > page.clientWidth + 1)) entry.examples.push(describe(element) + " — ends at " + Math.round(right + scrollX) + " px of " + page.clientWidth);
    }
  }

  const buffered = (type) => new Promise((resolve) => {
    try {
      const observer = new PerformanceObserver((list) => { observer.disconnect(); resolve(list.getEntries()); });
      observer.observe({ type, buffered: true });
      setTimeout(() => { observer.disconnect(); resolve([]); }, 150);
    } catch { resolve([]); }
  });
  const [paints, shifts, tasks] = await Promise.all(["largest-contentful-paint", "layout-shift", "longtask"].map(buffered));
  const [navigation] = performance.getEntriesByType("navigation");
  const ms = (value) => (value > 0 ? Math.round(value) : undefined);
  const lcp = paints.at(-1);
  return {
    findings: [...findings.values()],
    metrics: {
      timeToFirstByteMs: ms(navigation?.responseStart),
      firstContentfulPaintMs: ms(performance.getEntriesByName("first-contentful-paint")[0]?.startTime),
      largestContentfulPaintMs: ms(lcp?.startTime),
      largestElement: lcp?.element ? describe(lcp.element) : undefined,
      cumulativeLayoutShift: Math.round(shifts.filter((entry) => !entry.hadRecentInput).reduce((sum, entry) => sum + entry.value, 0) * 1000) / 1000,
      longTasks: tasks.length,
      loadMs: ms(navigation?.loadEventEnd),
      domElements: all("*").length,
    },
  };
}`;
