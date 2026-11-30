/* ==========================================================================
   WHBot — interface preferences & reporting helpers
   Theme (light/dark), display density, live connection strip, guide
   accordion and printable reports. Loaded after app.js.
   ========================================================================== */

const PREF_THEME_KEY = 'whbot.theme';
const PREF_DENSITY_KEY = 'whbot.density';

/* -- Theme ---------------------------------------------------------------- */

function currentTheme() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function syncThemeButton() {
    const btn = document.getElementById('themeToggleBtn');
    if (!btn) return;
    const dark = currentTheme() === 'dark';
    btn.title = dark ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الليلي';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', String(dark));
}

function refreshThemeDependentCharts() {
    if (typeof Chart === 'undefined') return;
    const overview = document.getElementById('tab-overview');
    if (!window.lastAnalytics || !overview || !overview.classList.contains('active')) return;
    renderAnalytics(window.lastAnalytics);
}

function applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(PREF_THEME_KEY, next); } catch (e) { /* storage may be blocked */ }
    syncThemeButton();
    refreshThemeDependentCharts();
}

function toggleTheme() {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
}

/* -- Density -------------------------------------------------------------- */

function syncDensityButton() {
    const btn = document.getElementById('densityToggleBtn');
    if (!btn) return;
    const compact = document.documentElement.dataset.density === 'compact';
    btn.setAttribute('aria-pressed', String(compact));
    btn.title = compact ? 'كثافة مضغوطة — اضغط للعودة إلى المريحة' : 'كثافة مريحة — اضغط للتبديل إلى المضغوطة';
}

function applyDensity(density) {
    const compact = density === 'compact';
    if (compact) {
        document.documentElement.dataset.density = 'compact';
    } else {
        delete document.documentElement.dataset.density;
    }
    try { localStorage.setItem(PREF_DENSITY_KEY, compact ? 'compact' : 'comfortable'); } catch (e) { /* ignore */ }
    syncDensityButton();
    refreshThemeDependentCharts();
}

function toggleDensity() {
    applyDensity(document.documentElement.dataset.density === 'compact' ? 'comfortable' : 'compact');
}

/* -- Live connection strip ------------------------------------------------ */

function updateConnectionStrip() {
    const strip = document.getElementById('connAlertStrip');
    const label = document.getElementById('connAlertText');
    if (!strip || !label || typeof accountsList === 'undefined' || !Array.isArray(accountsList)) return;

    const down = accountsList.filter(a => !a.isConnected);
    if (!down.length) {
        strip.classList.remove('is-visible');
        label.textContent = '';
        return;
    }

    const labelOf = a => a.user_name || a.name || (a.phone ? String(a.phone) : 'رقم');
    const names = down.slice(0, 3).map(labelOf).join('، ');

    const activeAcc = (typeof activeAccountId !== 'undefined' && activeAccountId)
        ? accountsList.find(a => a.id === Number(activeAccountId))
        : null;
    const activeDown = !!activeAcc && !activeAcc.isConnected;

    strip.classList.toggle('is-critical', activeDown);

    if (activeDown) {
        label.textContent = `الرقم النشط «${labelOf(activeAcc)}» غير متصل — أعد الربط لاستئناف الإرسال.`;
    } else if (down.length === 1) {
        label.textContent = `الرقم «${names}» غير متصل الآن — بقية الفروع تعمل بشكل طبيعي.`;
    } else {
        label.textContent = `${down.length} أرقام غير متصلة (${names}${down.length > 3 ? '…' : ''}) — الفرع النشط يعمل بشكل طبيعي.`;
    }

    strip.classList.add('is-visible');
}

/* -- Guide accordion ------------------------------------------------------ */

function guideCards() {
    return Array.from(document.querySelectorAll('#tab-guide > .card'))
        .filter(card => !card.classList.contains('guide-toolbar-card'));
}

function initGuideAccordion() {
    const guide = document.getElementById('tab-guide');
    if (!guide || guide.dataset.folds === 'ready') return;
    guide.dataset.folds = 'ready';

    let opened = 0;
    guideCards().forEach(card => {
        const header = card.querySelector(':scope > .card-header');
        if (!header) return;

        const body = document.createElement('div');
        body.className = 'guide-body';
        Array.from(card.children)
            .filter(el => el !== header)
            .forEach(el => body.appendChild(el));
        card.appendChild(body);

        const isOpen = opened === 0; // first section open, the rest folded
        opened++;
        card.classList.toggle('is-open', isOpen);

        header.setAttribute('role', 'button');
        header.setAttribute('aria-expanded', String(isOpen));
        header.tabIndex = 0;

        const toggle = () => {
            const open = card.classList.toggle('is-open');
            header.setAttribute('aria-expanded', String(open));
        };

        header.addEventListener('click', (event) => {
            if (event.target.closest('button, a, input, select, textarea')) return;
            toggle();
        });

        header.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggle();
            }
        });
    });
}

function setGuideOpen(open) {
    guideCards().forEach(card => {
        card.classList.toggle('is-open', !!open);
        const header = card.querySelector(':scope > .card-header');
        if (header) header.setAttribute('aria-expanded', String(!!open));
    });
}

/* -- Printable reports ---------------------------------------------------- */

function printActiveTab(docTitle) {
    const header = document.getElementById('printHeader');
    const titleEl = document.getElementById('printDocTitle');
    const metaEl = document.getElementById('printDocMeta');
    if (!header || !titleEl || !metaEl) {
        window.print();
        return;
    }

    if (document.getElementById('tab-guide').classList.contains('active')) {
        setGuideOpen(true);
    }

    const pageTitle = document.getElementById('pageTitle');
    const branchEl = document.getElementById('topbarAccountName');
    const phoneEl = document.getElementById('topbarAccountPhone');

    titleEl.textContent = docTitle || (pageTitle ? pageTitle.textContent.trim() : 'تقرير');
    const branch = branchEl ? branchEl.textContent.trim() : '';
    const phone = phoneEl ? phoneEl.textContent.trim() : '';
    const metaParts = [];
    if (branch) metaParts.push(`الفرع: ${branch}`);
    if (phone && phone !== '--') metaParts.push(`الرقم: ${phone}`);
    metaParts.push(new Date().toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }));
    metaEl.textContent = metaParts.join(' · ');

    window.print();
}

/* -- Boot ----------------------------------------------------------------- */

function initUiPreferences() {
    syncThemeButton();
    syncDensityButton();
    initGuideAccordion();
    updateConnectionStrip();
}

document.addEventListener('DOMContentLoaded', initUiPreferences);

// Keep the strip in sync with every accounts re-render.
(function wrapAccountRendering() {
    const baseRenderAccountsUI = window.renderAccountsUI;
    if (typeof baseRenderAccountsUI === 'function') {
        window.renderAccountsUI = function () {
            const result = baseRenderAccountsUI.apply(this, arguments);
            updateConnectionStrip();
            return result;
        };
    }

    const baseLoadAccounts = window.loadAccounts;
    if (typeof baseLoadAccounts === 'function') {
        window.loadAccounts = async function () {
            const result = await baseLoadAccounts.apply(this, arguments);
            updateConnectionStrip();
            return result;
        };
    }
})();

// --- Keyboard and screen-reader support for the main tab list ---------------
function initTabAccessibility() {
    const nav = document.querySelector('.nav-menu');
    if (!nav) return;

    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-orientation', 'vertical');
    nav.setAttribute('aria-label', 'أقسام البرنامج');

    const tabs = Array.from(nav.querySelectorAll('.nav-item'));
    tabs.forEach((tab) => {
        const name = tab.dataset.tab;
        if (!name) return;
        tab.id = `navtab-${name}`;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', `tab-${name}`);
    });

    document.querySelectorAll('.tab-pane').forEach((pane) => {
        const name = pane.id.replace(/^tab-/, '');
        pane.setAttribute('role', 'tabpanel');
        pane.setAttribute('aria-labelledby', `navtab-${name}`);
        pane.setAttribute('tabindex', '0');
    });

    const syncSelection = () => {
        tabs.forEach((tab) => {
            const isActive = tab.classList.contains('active');
            tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
            tab.tabIndex = isActive ? 0 : -1;
            if (isActive) tab.setAttribute('aria-current', 'page');
            else tab.removeAttribute('aria-current');
        });
    };

    nav.addEventListener('keydown', (event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();

        const currentIndex = tabs.indexOf(document.activeElement);
        let nextIndex = currentIndex;
        if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = tabs.length - 1;
        else if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1 + tabs.length) % tabs.length;
        else nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;

        const target = tabs[nextIndex];
        if (!target) return;
        tabs.forEach((tab) => { tab.tabIndex = -1; });
        target.tabIndex = 0;
        target.focus();
    });

    if (typeof window.switchTab === 'function') {
        const baseSwitchTab = window.switchTab;
        window.switchTab = function () {
            const result = baseSwitchTab.apply(this, arguments);
            syncSelection();
            return result;
        };
    }

    syncSelection();
}

document.addEventListener('DOMContentLoaded', initTabAccessibility);
