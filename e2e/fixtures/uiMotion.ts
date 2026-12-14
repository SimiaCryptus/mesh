import type { Locator, Page } from "@playwright/test";

/**
 * Installs a visible pointer cursor and click-ripple overlay in the page
 * (surviving navigations & reloads via addInitScript) so viewers of recorded
 * videos can clearly follow every click, hover, and typing action.
 */
export async function installDemoCursor(
  page: Page,
  enabled: boolean,
): Promise<void> {
  if (!enabled) return;

  await page.addInitScript(() => {
    const STYLE_ID = "demo-cursor-style";
    const LAYER_ID = "demo-cursor-layer";

    function mount() {
      if (!document.head || !document.body) return;

      if (!document.getElementById(STYLE_ID)) {
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = `
          #${LAYER_ID} {
            position: fixed;
            inset: 0;
            pointer-events: none;
            z-index: 2147483647;
            overflow: hidden;
          }
          #demo-cursor-pointer {
            position: fixed;
            top: 0;
            left: 0;
            width: 28px;
            height: 28px;
            transform: translate3d(-100px, -100px, 0);
            transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
            filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.45));
            will-change: transform;
          }
          .demo-click-ripple {
            position: fixed;
            width: 18px;
            height: 18px;
            margin-left: -9px;
            margin-top: -9px;
            border-radius: 999px;
            border: 3px solid #6ea8fe;
            background: rgba(110, 168, 254, 0.25);
            animation: demoRipple 520ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
            pointer-events: none;
          }
          @keyframes demoRipple {
            0% { transform: scale(0.6); opacity: 0.95; }
            100% { transform: scale(3.2); opacity: 0; }
          }
        `;
        document.head.appendChild(style);
      }

      if (!document.getElementById(LAYER_ID)) {
        const layer = document.createElement("div");
        layer.id = LAYER_ID;
        layer.innerHTML = `
          <svg id="demo-cursor-pointer" viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg">
            <path d="M4 2 L4 22 L9.5 16.8 L13.6 25 L16.8 23.4 L12.7 15.2 L20 15.2 Z"
                  fill="#ffffff" stroke="#0f172a" stroke-width="2" stroke-linejoin="round"/>
          </svg>
        `;
        document.body.appendChild(layer);
      }
    }

    (window as any).__demoCursorMove = (x: number, y: number) => {
      mount();
      const ptr = document.getElementById("demo-cursor-pointer");
      if (ptr) {
        ptr.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
      }
    };

    (window as any).__demoCursorClick = (x: number, y: number) => {
      mount();
      const layer = document.getElementById(LAYER_ID);
      if (!layer) return;
      const ring = document.createElement("div");
      ring.className = "demo-click-ripple";
      ring.style.left = `${Math.round(x)}px`;
      ring.style.top = `${Math.round(y)}px`;
      layer.appendChild(ring);
      window.setTimeout(() => ring.remove(), 560);
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", mount, { once: true });
    } else {
      mount();
    }
  });
}

async function glideToLocator(
  page: Page,
  locator: Locator,
): Promise<{ x: number; y: number } | null> {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) return null;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.evaluate(
    ([cx, cy]) => {
      (window as any).__demoCursorMove?.(cx, cy);
    },
    [x, y],
  );
  await page.mouse.move(x, y, { steps: 10 });
  await page.waitForTimeout(260);
  return { x, y };
}

/**
 * Smoothly moves the visible demo cursor to `locator`, triggers a click ripple,
 * clicks the element, and holds briefly so viewers can follow the action.
 */
export async function demoClick(
  page: Page,
  locator: Locator,
  enabled: boolean,
  postPauseMs = 340,
): Promise<void> {
  if (!enabled) {
    await locator.click();
    return;
  }
  const pt = await glideToLocator(page, locator);
  await page.waitForTimeout(140);
  if (pt) {
    await page.evaluate(
      ([cx, cy]) => {
        (window as any).__demoCursorClick?.(cx, cy);
      },
      [pt.x, pt.y],
    );
  }
  await locator.click();
  if (postPauseMs > 0) {
    await page.waitForTimeout(postPauseMs);
  }
}

/**
 * Glides to an input, focuses it, and types character-by-character so viewers
 * can read commands and form values as they are entered.
 */
export async function demoType(
  page: Page,
  locator: Locator,
  text: string,
  enabled: boolean,
  postPauseMs = 300,
): Promise<void> {
  if (!enabled) {
    await locator.fill(text);
    return;
  }
  await demoClick(page, locator, true, 120);
  await locator.fill("");
  const delay = Math.max(
    12,
    Math.min(32, Math.floor(2200 / Math.max(1, text.length))),
  );
  await locator.pressSequentially(text, { delay });
  if (postPauseMs > 0) {
    await page.waitForTimeout(postPauseMs);
  }
}

/**
 * Glides to a `<select>` element, selects the option, and pauses briefly.
 */
export async function demoSelect(
  page: Page,
  locator: Locator,
  value: string,
  enabled: boolean,
  postPauseMs = 380,
): Promise<void> {
  if (!enabled) {
    await locator.selectOption(value);
    return;
  }
  await glideToLocator(page, locator);
  await page.waitForTimeout(140);
  await locator.selectOption(value);
  if (postPauseMs > 0) {
    await page.waitForTimeout(postPauseMs);
  }
}
