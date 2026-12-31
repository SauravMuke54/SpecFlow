/* SpecFlow website interactions — no dependencies, no build step. */
(() => {
  // biome-ignore lint/suspicious/noRedundantUseStrict: This is a classic browser script, not an ES module.
  'use strict';

  const html = document.documentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));

  /* ------------------------------------------------------------- theme */

  const themeToggle = $('[data-theme-toggle]');
  const themeMeta = $('meta[name="theme-color"]');
  const prefersLight = window.matchMedia('(prefers-color-scheme: light)');

  function hasSavedTheme() {
    try {
      return localStorage.getItem('specflow-theme') !== null;
    } catch (_) {
      return false;
    }
  }

  function applyTheme(theme, persist) {
    html.dataset.theme = theme === 'light' ? 'light' : 'dark';
    if (persist) {
      try {
        localStorage.setItem('specflow-theme', html.dataset.theme);
      } catch (_) {
        /* private mode or storage disabled — theme still works for this page view */
      }
    }
    const isLight = html.dataset.theme === 'light';
    if (themeToggle) {
      const label = isLight ? 'Switch to dark theme' : 'Switch to light theme';
      themeToggle.setAttribute('aria-label', label);
      themeToggle.title = label;
    }
    if (themeMeta) {
      themeMeta.content = isLight ? '#f6f7fc' : '#070a14';
    }
  }

  applyTheme(html.dataset.theme, false);

  themeToggle?.addEventListener('click', () => {
    applyTheme(html.dataset.theme === 'light' ? 'dark' : 'light', true);
  });

  prefersLight.addEventListener?.('change', (event) => {
    if (!hasSavedTheme()) {
      applyTheme(event.matches ? 'light' : 'dark', false);
    }
  });

  /* ------------------------------------------------------ header + nav */

  const header = $('[data-header]');
  const navToggle = $('[data-nav-toggle]');
  const primaryNav = $('#primary-nav');

  function setNav(open) {
    if (!header || !navToggle) return;
    header.classList.toggle('nav-open', open);
    navToggle.setAttribute('aria-expanded', String(open));
  }

  navToggle?.addEventListener('click', () => {
    setNav(!header.classList.contains('nav-open'));
  });

  primaryNav?.addEventListener('click', (event) => {
    if (event.target.closest('a')) setNav(false);
  });

  document.addEventListener('click', (event) => {
    if (header?.classList.contains('nav-open') && !header.contains(event.target)) {
      setNav(false);
    }
  });

  function onScroll() {
    header?.classList.toggle('is-scrolled', window.scrollY > 8);
  }

  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  /* --------------------------------------------------- nav highlighting */

  const navLinks = $$('#primary-nav a[href^="#"]');
  const sectionLinks = new Map();
  for (const link of navLinks) {
    const id = link.getAttribute('href').slice(1);
    const section = document.getElementById(id);
    if (section) sectionLinks.set(section, link);
  }

  function setActiveNav(id) {
    for (const link of navLinks) {
      const active = link.getAttribute('href') === `#${id}`;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  }

  if ('IntersectionObserver' in window && sectionLinks.size > 0) {
    const navObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActiveNav(entry.target.id);
        }
      },
      { rootMargin: '-42% 0px -52% 0px', threshold: 0 },
    );
    for (const section of sectionLinks.keys()) navObserver.observe(section);
  }

  /* ------------------------------------------------------------- reveal */

  const reveals = $$('.reveal');
  if (reduceMotion || !('IntersectionObserver' in window)) {
    for (const el of reveals) el.classList.add('is-visible');
  } else {
    // The `.js` class opts into the hidden-until-observed reveal styles, so
    // content stays visible when scripting is unavailable or motion is reduced.
    html.classList.add('js');
    for (const el of reveals) {
      const siblings = el.parentElement
        ? Array.from(el.parentElement.children).filter((c) => c.classList.contains('reveal'))
        : [];
      const order = Math.max(0, siblings.indexOf(el));
      el.style.transitionDelay = `${Math.min(order, 5) * 70}ms`;
    }

    const revealObserver = new IntersectionObserver(
      (entries, observer) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
    );

    for (const el of reveals) revealObserver.observe(el);
  }

  /* ---------------------------------------------------- workflow tabs */

  const stageTabs = $$('[data-stage-tabs] [role="tab"]');
  const stagePanels = $$('[data-stage-panels] [role="tabpanel"]');

  function activateStage(tab, moveFocus) {
    const stage = tab.dataset.stage;
    for (const item of stageTabs) {
      const selected = item === tab;
      item.classList.toggle('is-active', selected);
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
    }
    for (const panel of stagePanels) {
      const selected = panel.dataset.panel === stage;
      panel.hidden = !selected;
      panel.classList.toggle('is-active', selected);
    }
    if (moveFocus) tab.focus();
  }

  stageTabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activateStage(tab, false));
    tab.addEventListener('keydown', (event) => {
      let nextIndex = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % stageTabs.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
        nextIndex = (index - 1 + stageTabs.length) % stageTabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = stageTabs.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      activateStage(stageTabs[nextIndex], true);
    });
  });

  /* ---------------------------------------------------------- lightbox */

  const lightbox = $('[data-lightbox-root]');
  const lightboxImage = $('[data-lightbox-image]');
  const lightboxCaption = $('[data-lightbox-caption]');
  const lightboxClose = $('[data-lightbox-close]');
  const lightboxPrev = $('[data-lightbox-prev]');
  const lightboxNext = $('[data-lightbox-next]');

  const shots = $$('.shot-btn').map((button, index) => ({
    index,
    src: button.dataset.lightbox || '',
    caption: button.dataset.caption || '',
    alt: $('img', button)?.alt || 'SpecFlow screenshot',
    trigger: button,
  }));

  let shotIndex = 0;
  let lastFocus = null;

  function renderShot() {
    const shot = shots[shotIndex];
    if (!shot || !lightboxImage || !lightboxCaption) return;
    lightboxImage.src = shot.src;
    lightboxImage.alt = shot.alt;
    lightboxCaption.textContent = shot.caption;

    // Warm the neighbouring screenshots so prev/next feels instant.
    for (const offset of [1, -1]) {
      const neighbour = shots[(shotIndex + offset + shots.length) % shots.length];
      if (neighbour) {
        const preload = new Image();
        preload.src = neighbour.src;
      }
    }
  }

  function openLightbox(index, trigger) {
    if (!lightbox || shots.length === 0) return;
    shotIndex = ((index % shots.length) + shots.length) % shots.length;
    // Prefer the gallery button itself: some browsers do not focus buttons on click.
    lastFocus =
      trigger instanceof HTMLElement
        ? trigger
        : document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement
          : null;
    renderShot();
    lightbox.classList.add('open');
    lightbox.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
    lightboxClose?.focus({ preventScroll: true });
  }

  function closeLightbox() {
    if (!lightbox?.classList.contains('open')) return;
    lightbox.classList.remove('open');
    lightbox.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('no-scroll');
    if (lightboxImage) lightboxImage.removeAttribute('src');
    if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
  }

  function stepLightbox(direction) {
    if (!lightbox?.classList.contains('open')) return;
    shotIndex = (shotIndex + direction + shots.length) % shots.length;
    renderShot();
  }

  for (const shot of shots) {
    shot.trigger.addEventListener('click', () => openLightbox(shot.index, shot.trigger));
  }

  lightboxClose?.addEventListener('click', closeLightbox);
  lightboxPrev?.addEventListener('click', () => stepLightbox(-1));
  lightboxNext?.addEventListener('click', () => stepLightbox(1));

  lightbox?.addEventListener('click', (event) => {
    if (event.target === lightbox) closeLightbox();
  });

  document.addEventListener('keydown', (event) => {
    if (lightbox?.classList.contains('open')) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeLightbox();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepLightbox(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepLightbox(1);
        return;
      }
      if (event.key === 'Tab') {
        const focusable = [lightboxClose, lightboxPrev, lightboxNext].filter(Boolean);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
    }

    if (event.key === 'Escape' && header?.classList.contains('nav-open')) {
      setNav(false);
      navToggle?.focus();
    }
  });

  /* ---------------------------------------------------------- copy code */

  const copyButton = $('[data-copy-target]');
  if (copyButton) {
    const copyLabel = $('span', copyButton);
    let resetTimer = 0;

    const fallbackCopy = (text) => {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } catch (_) {
        copied = false;
      }
      area.remove();
      return copied;
    };

    const selectTarget = (target) => {
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(target);
      selection.removeAllRanges();
      selection.addRange(range);
    };

    copyButton.addEventListener('click', async () => {
      const target = document.getElementById(copyButton.dataset.copyTarget || '');
      if (!target) return;

      const text = target.textContent
        .split('\n')
        .map((line) => line.replace(/^\$\s+/, ''))
        .join('\n')
        .trim();

      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(`${text}\n`);
          copied = true;
        }
      } catch (_) {
        copied = false;
      }
      if (!copied) copied = fallbackCopy(`${text}\n`);
      if (!copied) selectTarget(target);

      const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
      if (copyLabel) {
        copyLabel.textContent = copied ? 'Copied!' : isMac ? 'Press ⌘C' : 'Press Ctrl+C';
      }
      copyButton.classList.toggle('is-copied', copied);
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(
        () => {
          if (copyLabel) copyLabel.textContent = 'Copy';
          copyButton.classList.remove('is-copied');
        },
        copied ? 1800 : 3200,
      );
    });
  }

  /* --------------------------------------------------------------- FAQ */

  const faqItems = $$('.faq-list details');
  for (const item of faqItems) {
    item.addEventListener('toggle', () => {
      if (!item.open) return;
      for (const other of faqItems) {
        if (other !== item) other.open = false;
      }
    });
  }
})();
