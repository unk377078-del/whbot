// WHBot Pro - Multi-Account Frontend Application Logic v2.0
const socket = io();

// State
let currentTab = 'overview';
let activeAccountId = 1; // Strict account scope (never 'all')
let accountsList = [];
let contactFilterType = 'all'; // 'all', 'individuals', 'groups'
let tagsList = [];
let contactsData = { total: 0, page: 1, limit: 30, rows: [] };
let selectedContactIds = new Set();
let sequencesList = [];
let activeSequenceId = null;
let campaignsList = [];
let currentActiveCampaign = null;
let parsedImportContacts = [];
let searchDebounceTimer = null;
let currentModalAccountId = null;

// Initialization
document.addEventListener('DOMContentLoaded', () => {
    initNavigation();
    initSocketEvents();
    initAudioChimeState();
    requestNotificationPermission();
    loadAccounts();
    loadAnalytics();
    checkActiveCampaign();
    fetchCampaignReminders();
    setInterval(fetchCampaignReminders, 30000);
    initInboxSocketListener();

    document.addEventListener('click', (e) => {
        const dropdown = document.getElementById('customBranchDropdown');
        if (dropdown && dropdown.classList.contains('open') && !dropdown.contains(e.target)) {
            closeBranchDropdown();
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeBranchDropdown();
        }
    });
});

// ================= SOCKET.IO LISTENERS =================

function initSocketEvents() {
    socket.on('all_accounts_status', (statuses) => {
        updateAccountsStatusList(statuses);
    });

    socket.on('account_status_update', (data) => {
        handleAccountStatusUpdate(data);
    });

    socket.on('account_qr', (data) => {
        if (currentModalAccountId === data.accountId) {
            renderModalQRCode(data.qr);
        }
        loadAccounts();
    });

    socket.on('analytics_data', (analytics) => {
        renderAnalytics(analytics);
    });

    socket.on('contacts_synced', (data) => {
        showAlert(`تمت مزامنة ${data.count} جهة اتصال / مجموعة جديدة!`, 'info');
        loadContacts(contactsData.page);
        loadAnalytics();
        loadAccounts();
    });

    socket.on('sync_status', (data) => {
        showAlert(data.message, data.syncing ? 'info' : 'success');
        if (!data.syncing) {
            loadContacts(1);
            loadAnalytics();
            loadAccounts();
        }
    });

    socket.on('message_sent', (data) => {
        appendLiveLog(data);
        loadAnalytics();
    });

    socket.on('campaign_progress', (data) => {
        updateCampaignProgressUI(data);
    });

    socket.on('campaign_resting_countdown', (data) => {
        updateCampaignRestingUI(data);
    });

    socket.on('campaign_status_changed', (data) => {
        if (data.status === 'completed' || data.status === 'cancelled') {
            if (currentActiveCampaign && currentActiveCampaign.id === Number(data.campaignId)) {
                hideActiveCampaignBanner();
            }
        } else {
            checkActiveCampaign();
        }
        loadCampaigns();
        loadAnalytics();
    });
}

function handleAccountStatusUpdate(data) {
    const acc = accountsList.find(a => a.id === data.accountId);
    if (acc) {
        acc.status = data.status;
        if (data.user) {
            acc.phone = data.user.phone;
            acc.user_name = data.user.name;
            acc.profile_pic_url = data.user.profilePicUrl || acc.profile_pic_url;
            acc.isConnected = true;
        } else if (data.status === 'connected') {
            acc.isConnected = true;
        } else {
            acc.isConnected = false;
        }
    }
    renderAccountsUI();
    renderAccountsSelectDropdowns();
    updateTopbarIdentity();

    if (data.status === 'connected') {
        showAlert(data.message || `تم اتصال الرقم بنجاح!`, 'success');
        if (currentModalAccountId === data.accountId) {
            closeModal('accountQRModal');
        }
    }
}

function updateAccountsStatusList(statuses) {
    if (!Array.isArray(statuses)) return;
    statuses.forEach(s => {
        const acc = accountsList.find(a => a.id === s.accountId);
        if (acc) {
            acc.isConnected = s.isConnected;
            acc.isConnecting = s.isConnecting;
            acc.qrCode = s.qrCode;
            if (s.profilePicUrl) acc.profile_pic_url = s.profilePicUrl;
            if (s.userInfo) {
                if (s.userInfo.phone) acc.phone = s.userInfo.phone;
                if (s.userInfo.name) acc.user_name = s.userInfo.name;
            }
        }
    });
    renderAccountsUI();
    updateTopbarIdentity();
}

// ================= ACCOUNTS MANAGEMENT =================

async function loadAccounts() {
    try {
        const res = await fetch('/api/accounts');
        const data = await res.json();
        if (data.success) {
            accountsList = data.accounts;
            document.getElementById('navAccountsCount').textContent = accountsList.length;

            // Default to first account to keep contacts and groups isolated by default
            if (!activeAccountId && accountsList.length > 0) {
                activeAccountId = accountsList[0].id;
            }

            renderAccountsUI();
            renderAccountsSelectDropdowns();
            renderContactsAccountTabsBar();
            updateTopbarIdentity();
        }
    } catch (e) {
        console.error('Error loading accounts:', e);
    }
}

function updateTopbarIdentity() {
    const pill = document.getElementById('topbarIdentityPill');
    const avatarImg = document.getElementById('topbarAvatarImg');
    const avatarFallback = document.getElementById('topbarAvatarFallback');
    const nameEl = document.getElementById('topbarAccountName');
    const phoneEl = document.getElementById('topbarAccountPhone');
    const dot = document.getElementById('topbarStatusDot');
    if (!pill || !nameEl) return;

    let targetAcc = accountsList.find(a => a.id === Number(activeAccountId));
    if (!targetAcc) {
        targetAcc = accountsList.find(a => a.isConnected) || accountsList[0];
    }

    if (!targetAcc) {
        nameEl.textContent = 'لا يوجد رقم مسجل';
        phoneEl.textContent = 'اضغط لربط رقم';
        if (dot) dot.className = 'status-dot disconnected';
        if (avatarImg) avatarImg.style.setProperty('display', 'none', 'important');
        if (avatarFallback) avatarFallback.style.setProperty('display', 'flex', 'important');
        return;
    }

    const pic = targetAcc.profile_pic_url || targetAcc.profilePicUrl;
    if (pic && avatarImg && avatarFallback) {
        avatarImg.src = pic;
        avatarImg.style.setProperty('display', 'block', 'important');
        avatarFallback.style.setProperty('display', 'none', 'important');
        avatarImg.onerror = () => {
            avatarImg.style.setProperty('display', 'none', 'important');
            avatarFallback.style.setProperty('display', 'flex', 'important');
        };
    } else if (avatarImg && avatarFallback) {
        avatarImg.style.setProperty('display', 'none', 'important');
        avatarFallback.style.setProperty('display', 'flex', 'important');
    }

    const displayName = targetAcc.user_name ? `${targetAcc.name} (${targetAcc.user_name})` : targetAcc.name;
    nameEl.textContent = displayName;
    phoneEl.innerHTML = targetAcc.phone ? 
        `<i class="fa-solid fa-mobile-screen phone-icon"></i><span dir="ltr">${escapeHtml(targetAcc.phone)}</span>` :
        (targetAcc.isConnected ? 'متصل وجاهز' : (targetAcc.status === 'scan_qr' ? 'بانتظار المسح' : 'غير متصل'));

    if (dot) {
        dot.className = 'status-dot ' + (targetAcc.isConnected ? 'connected' : (targetAcc.status === 'scan_qr' ? 'scan_qr' : 'disconnected'));
    }
    pill.title = targetAcc.isConnected ? `متصل بالفرع "${targetAcc.name}" (${targetAcc.phone || ''})` : 'انقر لإدارة ومسح رمز الـ QR';

    // Update Sidebar Branch Info
    const sideDot = document.getElementById('sidebarBranchStatusDot');
    const sidePhone = document.getElementById('sidebarBranchPhone');
    const sideQuota = document.getElementById('sidebarBranchQuota');
    if (sideDot) sideDot.className = 'branch-status-dot ' + (targetAcc.isConnected ? 'online' : 'offline');
    if (sidePhone) {
        sidePhone.innerHTML = targetAcc.phone ? 
            `<i class="fa-solid fa-mobile-screen phone-icon"></i> <span dir="ltr">${escapeHtml(targetAcc.phone)}</span>` :
            (targetAcc.isConnected ? 'متصل' : 'غير متصل');
    }
    if (sideQuota && targetAcc.sentToday !== undefined) {
        const left = Math.max(0, 80 - (targetAcc.sentToday || 0));
        sideQuota.innerHTML = `<i class="fa-solid fa-shield-halved"></i> <span>المتبقي: ${left} رسالة</span>`;
    }
    renderCustomBranchDropdown();
}

function toggleBranchDropdown(event) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }
    const dropdown = document.getElementById('customBranchDropdown');
    const btn = document.getElementById('branchDropdownBtn');
    if (!dropdown) return;
    const isOpen = dropdown.classList.toggle('open');
    if (btn) btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
}

function closeBranchDropdown() {
    const dropdown = document.getElementById('customBranchDropdown');
    const btn = document.getElementById('branchDropdownBtn');
    if (dropdown) dropdown.classList.remove('open');
    if (btn) btn.setAttribute('aria-expanded', 'false');
}

function selectBranchAccount(accId) {
    closeBranchDropdown();
    const activeSelect = document.getElementById('activeAccountSelect');
    if (activeSelect) activeSelect.value = accId;
    handleAccountSwitch(accId);
}

function renderCustomBranchDropdown() {
    const menu = document.getElementById('branchDropdownMenu');
    const btnName = document.getElementById('branchBtnName');
    const btnPhone = document.getElementById('branchBtnPhone');
    const btnDot = document.getElementById('branchBtnDot');

    if (!menu) return;

    const currentId = activeAccountId ? Number(activeAccountId) : (accountsList[0] ? accountsList[0].id : 1);
    const activeAcc = accountsList.find(a => a.id === currentId) || accountsList[0];

    if (activeAcc) {
        if (btnName) btnName.textContent = activeAcc.name;
        if (btnPhone) {
            btnPhone.innerHTML = `<i class="fa-solid fa-mobile-screen phone-icon"></i> <span>${activeAcc.phone ? escapeHtml(activeAcc.phone) : 'بدون رقم'}</span>`;
        }
        if (btnDot) {
            btnDot.className = 'branch-dot ' + (activeAcc.isConnected ? 'online' : (activeAcc.status === 'scan_qr' ? 'scan_qr' : 'offline'));
        }
    } else {
        if (btnName) btnName.textContent = 'لا توجد أرقام مسجلة';
        if (btnPhone) btnPhone.innerHTML = `<i class="fa-solid fa-mobile-screen phone-icon"></i> <span>--</span>`;
        if (btnDot) btnDot.className = 'branch-dot offline';
    }

    if (accountsList.length === 0) {
        menu.innerHTML = '<div class="branch-menu-empty">لا توجد أرقام مسجلة بعد. اضغط "ربط رقم" للبدء.</div>';
        return;
    }

    let menuHtml = '';
    accountsList.forEach(a => {
        const isSelected = (a.id === currentId);
        const statusClass = a.isConnected ? 'online' : (a.status === 'scan_qr' ? 'scan_qr' : 'offline');
        const phoneFormatted = a.phone ? escapeHtml(a.phone) : 'بدون رقم مسجل';
        const pic = a.profile_pic_url || a.profilePicUrl;

        menuHtml += `
            <div class="branch-menu-item ${isSelected ? 'active' : ''}" onclick="selectBranchAccount(${a.id})" role="option" aria-selected="${isSelected}">
                <div class="branch-item-left">
                    <span class="branch-item-dot ${statusClass}"></span>
                    ${pic ? 
                        `<img src="${escapeHtml(pic)}" class="branch-item-avatar" alt="" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                         <div class="branch-item-avatar-fallback" style="display:none;"><i class="fa-brands fa-whatsapp"></i></div>` : 
                        `<div class="branch-item-avatar-fallback"><i class="fa-brands fa-whatsapp"></i></div>`
                    }
                    <div class="branch-item-meta">
                        <strong class="branch-item-name">${escapeHtml(a.name)}</strong>
                        <span class="branch-item-phone" dir="ltr"><i class="fa-solid fa-mobile-screen phone-icon"></i> <span>${phoneFormatted}</span></span>
                    </div>
                </div>
                ${isSelected ? '<i class="fa-solid fa-check branch-item-check"></i>' : ''}
            </div>
        `;
    });

    menu.innerHTML = menuHtml;
}

function renderAccountsSelectDropdowns() {
    const activeSelect = document.getElementById('activeAccountSelect');
    const campSelect = document.getElementById('campAccountSelect');
    const importSelect = document.getElementById('importAccountSelect');
    const quickSelect = document.getElementById('quickAccountSelect');
    const contactFormSelect = document.getElementById('contactFormAccount');
    const autoReplySelect = document.getElementById('autoReplyAccountId');

    const defaultAccId = activeAccountId ? Number(activeAccountId) : (accountsList[0] ? accountsList[0].id : 1);

    if (activeSelect) {
        activeSelect.innerHTML = '';
        accountsList.forEach(a => {
            const stateText = a.isConnected ? 'متصل' : (a.status === 'scan_qr' ? 'بانتظار المسح' : 'غير متصل');
            const phoneText = a.phone ? ` — ${a.phone}` : '';
            activeSelect.innerHTML += `<option value="${a.id}">${escapeHtml(a.name)}${phoneText} · ${stateText}</option>`;
        });
        activeSelect.value = defaultAccId;
    }

    if (campSelect) {
        campSelect.innerHTML = '';
        accountsList.forEach(a => {
            const stateText = a.isConnected ? 'متصل' : 'غير متصل';
            campSelect.innerHTML += `<option value="${a.id}">${escapeHtml(a.name)}${a.phone ? ` — ${a.phone}` : ''} · ${stateText}</option>`;
        });
        campSelect.value = defaultAccId;
    }

    if (importSelect) {
        importSelect.innerHTML = '';
        accountsList.forEach(a => {
            importSelect.innerHTML += `<option value="${a.id}">${escapeHtml(a.name)} ${a.phone ? `— ${a.phone}` : ''}</option>`;
        });
        importSelect.value = defaultAccId;
    }

    if (quickSelect) {
        quickSelect.innerHTML = '';
        accountsList.forEach(a => {
            quickSelect.innerHTML += `<option value="${a.id}">${escapeHtml(a.name)} ${a.phone ? `— ${a.phone}` : ''}</option>`;
        });
        quickSelect.value = defaultAccId;
    }

    if (contactFormSelect) {
        contactFormSelect.innerHTML = '';
        accountsList.forEach(a => {
            contactFormSelect.innerHTML += `<option value="${a.id}">${escapeHtml(a.name)}</option>`;
        });
        contactFormSelect.value = defaultAccId;
    }

    if (autoReplySelect) {
        autoReplySelect.innerHTML = '';
        accountsList.forEach(a => {
            autoReplySelect.innerHTML += `<option value="${a.id}">${escapeHtml(a.name)} ${a.phone ? `— ${a.phone}` : ''}</option>`;
        });
        autoReplySelect.value = defaultAccId;
    }

    renderCustomBranchDropdown();
}

function handleAccountSwitch(val) {
    activeAccountId = Number(val || 1);
    groupsActiveAccountId = activeAccountId;

    const quickSelect = document.getElementById('quickAccountSelect');
    if (quickSelect) quickSelect.value = activeAccountId;

    const campSelect = document.getElementById('campAccountSelect');
    if (campSelect) campSelect.value = activeAccountId;

    const titleEl = document.getElementById('contactsAccountTitle');
    const syncBtn = document.getElementById('btnSyncContacts');

    const acc = accountsList.find(a => a.id === activeAccountId);
    if (titleEl) titleEl.textContent = `جهات اتصال: ${acc?.name || 'الفرع المختار'} ${acc?.phone ? `(${acc.phone})` : ''}`;
    if (syncBtn) syncBtn.innerHTML = `<i class="fa-solid fa-rotate"></i> مزامنة "${acc?.name || 'الفرع'}" الآن`;

    renderContactsAccountTabsBar();
    renderGroupsAccountPills();
    updateTopbarIdentity();
    fetchCampaignReminders();

    // Fast selective refresh for current active tab only (Zero lag)
    if (currentTab === 'overview') loadAnalytics();
    else if (currentTab === 'contacts') { loadTags(); loadContacts(1); }
    else if (currentTab === 'groups') loadGroups();
    else if (currentTab === 'campaigns') loadCampaigns();
    else if (currentTab === 'logs') loadLogs();
    else if (currentTab === 'autoreply') loadAutoReplies();
    else if (currentTab === 'inbox') loadInboxConversations();
    else if (currentTab === 'accounts') loadAccounts();
}

function renderContactsAccountTabsBar() {
    const container = document.getElementById('contactsAccountTabsBar');
    if (!container) return;

    if (accountsList.length === 0) {
        container.innerHTML = '<span class="text-muted">لا توجد أرقام مسجلة بعد.</span>';
        return;
    }

    let html = '';
    accountsList.forEach(a => {
        const isActive = activeAccountId == a.id;
        const total = (Number(a.contacts_count) || 0) + (Number(a.groups_count) || 0);
        const icon = a.isConnected ? 'fa-circle-check text-emerald' : 'fa-mobile-screen';

        html += `
            <button type="button" class="account-pill-btn ${isActive ? 'active' : ''}" onclick="switchContactsAccount(${a.id})">
                <i class="fa-solid ${icon}"></i>
                <span>${escapeHtml(a.name)}</span>
                ${a.phone ? `<small dir="ltr"><i class="fa-solid fa-mobile-screen phone-icon"></i> ${escapeHtml(a.phone)}</small>` : ''}
                <span class="pill-count">${total} جهة مسجلة</span>
            </button>
        `;
    });

    container.innerHTML = html;
}

function switchContactsAccount(accId) {
    const activeSelect = document.getElementById('activeAccountSelect');
    if (activeSelect) activeSelect.value = accId;
    handleAccountSwitch(accId);
}

function renderAccountsUI() {
    renderOverviewAccountsGrid();
    renderAccountsCardsGrid();
    renderContactsAccountTabsBar();
}

function renderOverviewAccountsGrid() {
    const container = document.getElementById('overviewAccountsQuickGrid');
    if (!container) return;

    if (accountsList.length === 0) {
        container.innerHTML = '<p class="text-muted text-center p-3">لم يتم تسجيل أي رقم بعد.</p>';
        return;
    }

    let html = '';
    accountsList.forEach(a => {
        const isConn = a.isConnected;
        const isQr = a.status === 'scan_qr' || a.qrCode;
        const isSelected = activeAccountId == a.id;
        const pic = a.profile_pic_url || a.profilePicUrl;

        html += `
            <div class="account-mini-card ${isSelected ? 'active-account' : ''}" onclick="selectAccountFromCard(${a.id})">
                <div class="acc-mini-left">
                    <div class="acc-avatar" style="${isConn ? 'background:var(--tint-success-soft); color:var(--color-success);' : 'background:var(--tint-error-soft); color:var(--color-error);'}">
                        ${pic ? 
                            `<img src="${pic}" class="acc-avatar-img" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" onerror="this.style.display='none'; this.nextElementSibling.style.display='inline';">
                             <i class="fa-brands fa-whatsapp" style="display:none;"></i>` : 
                            `<i class="fa-brands fa-whatsapp"></i>`
                        }
                    </div>
                    <div class="acc-mini-details">
                        <strong>${escapeHtml(a.name)} ${a.user_name ? `<small style="color:var(--primary); font-weight:normal;">(${escapeHtml(a.user_name)})</small>` : ''}</strong>
                        <span>${a.phone ? `<span dir="ltr" style="display:inline-flex; align-items:center; gap:4px;"><i class="fa-solid fa-mobile-screen phone-icon"></i> ${escapeHtml(a.phone)}</span>` : (isQr ? 'بانتظار مسح الـ QR' : 'غير متصل')}</span>
                    </div>
                </div>
                <div>
                    ${isConn ? 
                        '<span class="status-pill connected"><span class="pulse-indicator"></span> متصل</span>' : 
                        (isQr ? 
                            `<button class="btn btn-sm btn-primary" onclick="event.stopPropagation(); showAccountQRModal(${a.id})"><i class="fa-solid fa-qrcode"></i> امسح الـ QR</button>` : 
                            `<button class="btn btn-sm btn-secondary" onclick="event.stopPropagation(); connectAccount(${a.id})"><i class="fa-solid fa-plug"></i> ربط</button>`
                        )
                    }
                </div>
            </div>
        `;
    });
    container.innerHTML = html;
}

function selectAccountFromCard(id) {
    const select = document.getElementById('activeAccountSelect');
    if (select) {
        select.value = id;
        handleAccountSwitch(id);
        showAlert(`تم التبديل إلى "${accountsList.find(a=>a.id === id)?.name}"`, 'info');
    }
}

function renderAccountsCardsGrid() {
    const container = document.getElementById('accountsCardsGrid');
    if (!container) return;

    if (accountsList.length === 0) {
        container.innerHTML = '<p class="text-muted text-center p-5">لا توجد أرقام مسجلة. اضغط على "ربط رقم واتساب جديد" للبدء.</p>';
        return;
    }

    let html = '';
    accountsList.forEach(a => {
        const isConn = a.isConnected;
        const isQr = a.status === 'scan_qr' || a.qrCode;
        const pic = a.profile_pic_url || a.profilePicUrl;

        html += `
            <div class="account-card" id="accCard-${a.id}">
                <div>
                    <div class="account-card-header">
                        <div class="acc-identity">
                            <div class="acc-big-avatar">
                                ${pic ? 
                                    `<img src="${pic}" class="acc-avatar-img" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                                     <div class="avatar-fallback" style="display:none;"><i class="fa-brands fa-whatsapp"></i></div>` :
                                    `<i class="fa-brands fa-whatsapp"></i>`
                                }
                            </div>
                            <div class="acc-meta">
                                <h3>${escapeHtml(a.name)}</h3>
                                <p dir="ltr" style="text-align:right; display:flex; align-items:center; gap:6px;"><i class="fa-solid fa-mobile-screen phone-icon"></i> <span>${a.phone ? escapeHtml(a.phone) : 'لم يتم ربط رقم الهاتف بعد'}</span></p>
                                ${a.user_name ? `<span class="acc-whatsapp-name"><i class="fa-solid fa-circle-check"></i> الاسم على واتساب: <strong>${escapeHtml(a.user_name)}</strong></span>` : ''}
                            </div>
                        </div>
                        <span class="status-pill ${isConn ? 'connected' : (isQr ? 'scan_qr' : 'disconnected')}">
                            ${isConn ? 'متصل وجاهز' : (isQr ? 'بانتظار المسح' : 'غير متصل')}
                        </span>
                    </div>

                    <div class="acc-stats-box">
                        <div class="acc-stat-col">
                            <span>جهات الاتصال</span>
                            <strong>${Number(a.contacts_count || 0).toLocaleString()}</strong>
                        </div>
                        <div class="acc-stat-col">
                            <span>المجموعات</span>
                            <strong>${Number(a.groups_count || 0).toLocaleString()}</strong>
                        </div>
                        <div class="acc-stat-col">
                            <span>الرسائل المرسلة</span>
                            <strong>${Number(a.sent_count || 0).toLocaleString()}</strong>
                        </div>
                    </div>
                </div>

                <div class="account-card-actions">
                    <button class="btn btn-sm btn-outline" onclick="editAccountNamePrompt(${a.id}, '${escapeForJs(a.name)}')" title="تعديل اسم أو تسمية هذا الرقم">
                        <i class="fa-solid fa-pen-to-square"></i> تعديل الاسم
                    </button>
                    ${!isConn ? `
                        <button class="btn btn-sm btn-primary" onclick="showAccountQRModal(${a.id})">
                            <i class="fa-solid fa-qrcode"></i> مسح رمز الـ QR
                        </button>
                    ` : `
                        <button class="btn btn-sm btn-secondary" onclick="syncSpecificAccount(${a.id})">
                            <i class="fa-solid fa-rotate"></i> مزامنة هذا الرقم
                        </button>
                        <button class="btn btn-sm btn-outline-danger" onclick="logoutSpecificAccount(${a.id})">
                            <i class="fa-solid fa-right-from-bracket"></i> فصل الرقم
                        </button>
                    `}
                    ${accountsList.length > 1 ? `
                        <button class="btn btn-sm btn-outline-danger" onclick="deleteSpecificAccount(${a.id}, '${escapeForJs(a.name)}')" title="حذف الرقم من النظام">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    ` : ''}
                </div>
            </div>
        `;
    });
    container.innerHTML = html;
}

// Show Add Account Modal
function showAddAccountModal() {
    document.getElementById('newAccountName').value = '';
    openModal('addAccountModal');
}

async function handleCreateAccount(e) {
    e.preventDefault();
    const name = document.getElementById('newAccountName').value.trim();
    if (!name) return;

    try {
        const res = await fetch('/api/accounts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        const data = await res.json();
        if (data.success) {
            closeModal('addAccountModal');
            showAlert(`تم إضافة "${name}" بنجاح! جاري فتح رمز الـ QR للمسح...`, 'success');
            await loadAccounts();
            showAccountQRModal(data.account.id);
        } else {
            showAlert(data.error || 'حدث خطأ', 'error');
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    }
}

// Show QR Modal for a specific account
async function showAccountQRModal(accountId, force = false) {
    currentModalAccountId = Number(accountId);
    const acc = accountsList.find(a => a.id === currentModalAccountId);
    document.getElementById('accountQRModalTitle').textContent = `مسح رمز الـ QR لـ "${acc?.name || 'الرقم'}"`;

    const img = document.getElementById('modalQRImage');
    const loading = document.getElementById('modalQRLoading');
    img.style.display = 'none';
    loading.style.display = 'flex';

    openModal('accountQRModal');

    // Trigger connect
    try {
        const query = force ? '?force=1' : '';
        const res = await fetch(`/api/accounts/${accountId}/connect${query}`, { method: 'POST' });
        const data = await res.json();
        if (data.status && data.status.qrCode) {
            renderModalQRCode(data.status.qrCode);
        }
    } catch (err) {
        console.error('Error connecting account:', err);
    }
}

function renderModalQRCode(qrDataUrl) {
    const img = document.getElementById('modalQRImage');
    const loading = document.getElementById('modalQRLoading');
    if (img && loading) {
        img.src = qrDataUrl;
        img.style.display = 'block';
        loading.style.display = 'none';
    }
}

async function reloadModalQR() {
    if (currentModalAccountId) {
        const img = document.getElementById('modalQRImage');
        const loading = document.getElementById('modalQRLoading');
        if (img) img.style.display = 'none';
        if (loading) loading.style.display = 'flex';
        try {
            showAlert('جاري إعادة توليد رمز QR فوري وجديد...', 'info');
            const res = await fetch(`/api/accounts/${currentModalAccountId}/connect?force=1`, { method: 'POST' });
            const data = await res.json();
            if (data.status && data.status.qrCode) {
                renderModalQRCode(data.status.qrCode);
            }
        } catch (err) {
            console.error('Error refreshing QR:', err);
        }
    }
}

async function connectAccount(accountId) {
    showAccountQRModal(accountId, true);
}

async function editAccountNamePrompt(accountId, currentName) {
    const newName = prompt('أدخل الاسم الجديد للرقم:', currentName);
    if (!newName || !newName.trim() || newName.trim() === currentName) return;

    try {
        const res = await fetch(`/api/accounts/${accountId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: newName.trim() })
        });
        const data = await res.json();
        if (data.success) {
            showAlert(`تم تغيير اسم الرقم إلى "${newName.trim()}" بنجاح!`, 'success');
            loadAccounts();
        } else {
            showAlert(data.error || 'فشل تعديل الاسم', 'error');
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function logoutSpecificAccount(accountId) {
    const acc = accountsList.find(a => a.id === Number(accountId));
    if (!confirm(`هل أنت متأكد من رغبتك في فصل وتسجيل الخروج من "${acc?.name}"؟`)) return;

    try {
        await fetch(`/api/accounts/${accountId}/logout`, { method: 'POST' });
        showAlert(`تم فصل الرقم "${acc?.name}".`, 'info');
        loadAccounts();
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function deleteSpecificAccount(accountId, name) {
    if (!confirm(`تحذير: هل أنت متأكد من حذف الحساب "${name}" نهائياً من النظام بجميع جهات اتصاله الخاصة؟`)) return;

    try {
        const res = await fetch(`/api/accounts/${accountId}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم حذف الحساب بنجاح', 'success');
            if (activeAccountId == accountId) {
                activeAccountId = accountsList[0]?.id || 1;
            }
            loadAccounts();
            loadContacts(1);
            loadAnalytics();
        } else {
            showAlert(data.error || 'فشل حذف الحساب', 'error');
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function syncSpecificAccount(accountId) {
    try {
        showAlert(`جاري مزامنة جهات ومجموعات الرقم...`, 'info');
        const res = await fetch(`/api/accounts/${accountId}/sync`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            showAlert(`اكتملت المزامنة بنجاح! تم العثور على ${data.groupCount || 0} مجموعة.`, 'success');
            loadAccounts();
            loadContacts(1);
            loadAnalytics();
        }
    } catch (err) {
        showAlert('خطأ أثناء المزامنة: ' + err.message, 'error');
    }
}

function syncActiveAccountWhatsApp() {
    const targetId = Number(activeAccountId || accountsList[0]?.id || 1);
    syncSpecificAccount(targetId);
}

// ================= NAVIGATION =================

function initNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            const tab = item.getAttribute('data-tab');
            switchTab(tab);
        });
    });
}

function switchTab(tabId) {
    currentTab = tabId;

    document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
    const activeNav = document.querySelector(`.nav-item[data-tab="${tabId}"]`);
    if (activeNav) activeNav.classList.add('active');

    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
    const activePane = document.getElementById(`tab-${tabId}`);
    if (activePane) activePane.classList.add('active');

    const headers = {
        overview: { title: 'لوحة المؤشرات والتحليلات', sub: 'نظرة شاملة على أداء حساباتك وحملات الإرسال النشطة' },
        accounts: { title: 'إدارة أرقام وحسابات الواتساب', sub: 'ربط وإدارة عدة هواتف وأرقام مع عزل كامل لكل رقم' },
        contacts: { title: 'جهات الاتصال (أفراد)', sub: 'إدارة وتصنيف العملاء الفرديين التابعين لكل رقم' },
        groups: { title: 'مجموعات الواتساب (جروبات)', sub: 'مساحة مخصصة للتحكم في الجروبات وإرسال منشورات وتنبيهات مباشرة لجميع الأعضاء' },
        sequences: { title: 'سلاسل الرسائل والترتيب', sub: 'بناء سلاسل تسويقية متتابعة وإعادة ترتيبها بالسحب أو الأزرار' },
        campaigns: { title: 'الحملات والجدولة ونظام الأمان', sub: 'إرسال حملات بمواعيد محددة مع فواصل زمنية وفترات استراحة' },
        logs: { title: 'سجل الإرسال الحي والتقارير', sub: 'تتبع كل رسالة تم إرسالها ووقتها والرقم الذي أرسلها وحالتها' },
        inbox: { title: 'المحادثات والرسائل المباشرة للفرع', sub: 'صندوق رسائل واتساب الحي مع إمكانية الرد الفوري المباشر' },
        autoreply: { title: 'الرد الآلي الذكي (Chatbot أسعار الفرع)', sub: 'ردود آلية ذكية للرد الفوري على الأسعار والعناوين والعروض مع فواصل طبيعية' },
        insights: { title: 'العملاء والتحليلات الذكية', sub: 'أصناف العملاء (بيضاء، بلدي، صدور، وراك)، العملاء الخاملون، وأفضل عميل في كل صنف' },
        conversations: { title: 'المحادثات المحفوظة', sub: 'كل المحادثات اللي اتخزن نصها من واتساب مع صنفها وعدد رسائلها' },
        quicksend: { title: 'إرسال رسالة تجريبية مباشرة', sub: 'اختبار الاتصال بأي رقم مباشرة للتأكد من جاهزية النظام' },
        guide: { title: 'دليل العمل والتشغيل الآمن ومكافحة الحظر', sub: 'التعليمات والمعايير الدقيقة لعدد الرسائل، التوقيت، الفواصل، واستراتيجيات حماية الأرقام' },
        system: { title: 'النظام والنسخ الاحتياطي', sub: 'حالة قاعدة البيانات والملفات المرفوعة، النسخ الاحتياطية اليومية، وصيانة السجلات' },
        developer: { title: 'لوحة المطوّر', sub: 'كل عميل وكود تفعيل وصلاحيته والأجهزة والأرقام المستخدمة عليه' }
    };

    const h = headers[tabId] || { title: 'WHBot Pro', sub: '' };
    document.getElementById('pageTitle').textContent = h.title;
    document.getElementById('pageSubtitle').textContent = h.sub;

    if (tabId === 'overview') { loadAnalytics(); loadAccounts(); }
    if (tabId === 'accounts') loadAccounts();
    if (tabId === 'inbox') loadInboxConversations();
    if (tabId === 'autoreply') { loadAutoReplies(); if (typeof loadAiBotConfig === 'function') loadAiBotConfig(); }
    if (tabId === 'insights' && typeof loadInsights === 'function') loadInsights(false);
    if (tabId === 'conversations' && typeof loadConversations === 'function') loadConversations(false);
    if (tabId === 'contacts') { loadTags(); loadContacts(contactsData.page || 1); }
    if (tabId === 'groups') loadGroups();
    if (tabId === 'sequences') loadSequences();
    if (tabId === 'campaigns') { loadSequences(); loadCampaigns(); }
    if (tabId === 'logs') loadLogs();
    if (tabId === 'guide') runSafetyCalculator();
    if (tabId === 'system' && typeof loadSystemStatus === 'function') loadSystemStatus(false);
    if (tabId === 'developer' && typeof loadDeveloperDashboard === 'function') loadDeveloperDashboard(false);
}

function refreshCurrentTab() {
    switchTab(currentTab);
    checkActiveCampaign();
    showAlert('تم تحديث البيانات!', 'success');
}

// ================= ANALYTICS =================

async function loadAnalytics() {
    try {
        const query = `?accountId=${activeAccountId || 1}`;
        const res = await fetch(`/api/analytics${query}`);
        const data = await res.json();
        if (data.success && data.analytics) {
            renderAnalytics(data.analytics);
        }
    } catch (e) {
        console.error('Error fetching analytics:', e);
    }
}

function renderAnalytics(analytics) {
    window.lastAnalytics = analytics;
    document.getElementById('statTotalAccounts').textContent = Number(analytics.totalAccounts || accountsList.length || 0).toLocaleString();
    document.getElementById('statTotalIndividuals').textContent = Number(analytics.totalIndividuals || 0).toLocaleString();
    document.getElementById('statTotalGroups').textContent = Number(analytics.totalGroups || 0).toLocaleString();
    document.getElementById('statSuccessRate').textContent = analytics.successRate || '100';

    document.getElementById('statSentLogs').textContent = Number(analytics.sentLogs || 0).toLocaleString();
    document.getElementById('statFailedLogs').textContent = Number(analytics.failedLogs || 0).toLocaleString();

    const indBadge = document.getElementById('countIndividualsBadge');
    const grpBadge = document.getElementById('countGroupsBadge');
    if (indBadge) indBadge.textContent = analytics.totalIndividuals || 0;
    if (grpBadge) grpBadge.textContent = analytics.totalGroups || 0;

    const navContacts = document.getElementById('navContactsCount');
    const navGroups = document.getElementById('navGroupsCount');
    if (navContacts) navContacts.textContent = analytics.totalIndividuals || 0;
    if (navGroups) navGroups.textContent = analytics.totalGroups || 0;

    const tagContainer = document.getElementById('analyticsTagBars');
    if (tagContainer && Array.isArray(analytics.tagBreakdown)) {
        if (analytics.tagBreakdown.length === 0) {
            tagContainer.innerHTML = '<p class="text-muted text-center p-3">لا توجد جهات اتصال مصنفة بعد.</p>';
        } else {
            const maxCount = Math.max(...analytics.tagBreakdown.map(t => t.count), 1);
            let html = '';
            analytics.tagBreakdown.forEach(t => {
                const percent = Math.round((t.count / maxCount) * 100);
                html += `
                    <div class="analytics-bar-item">
                        <div class="analytics-bar-header">
                            <span style="display:flex; align-items:center; gap:6px;">
                                <span style="width:10px; height:10px; border-radius:50%; background-color:${t.color}; display:inline-block;"></span>
                                <strong>${escapeHtml(t.name)}</strong>
                            </span>
                            <span><strong>${t.count}</strong> عميل</span>
                        </div>
                        <div class="analytics-bar-track">
                            <div class="analytics-bar-fill" style="width: ${percent}%; background-color: ${t.color};"></div>
                        </div>
                    </div>
                `;
            });
            tagContainer.innerHTML = html;
        }
    }

    const errBox = document.getElementById('commonErrorsBox');
    const errList = document.getElementById('commonErrorsList');
    if (errBox && errList && Array.isArray(analytics.commonErrors) && analytics.commonErrors.length > 0) {
        errBox.style.display = 'block';
        let errHtml = '<ul style="padding-right:16px;">';
        analytics.commonErrors.forEach(e => {
            errHtml += `<li>${escapeHtml(e.error_message)} (${e.count} مرة)</li>`;
        });
        errHtml += '</ul>';
        errList.innerHTML = errHtml;
    } else if (errBox) {
        errBox.style.display = 'none';
    }

    renderAnalyticsCharts(analytics);
}

// Read a design token so canvas charts follow the active theme.
function uiColor(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--color-' + name).trim();
    return value || fallback;
}

let chartContactsInstance = null;
let chartTagsInstance = null;
let chartDeliveryInstance = null;
let chartCampaignsInstance = null;

function renderAnalyticsCharts(analytics) {
    if (typeof Chart === 'undefined') return;
    if (currentTab !== 'overview') return;

    // Chart defaults follow the active theme (light / dark)
    Chart.defaults.font.family = getComputedStyle(document.documentElement).getPropertyValue('--font-body').trim() || 'sans-serif';
    Chart.defaults.color = uiColor('muted', '#78736a');

    // 1. Chart: Contacts Health & Structure (Doughnut)
    const ctxContacts = document.getElementById('chartContactsStructure');
    if (ctxContacts) {
        if (chartContactsInstance) chartContactsInstance.destroy();

        const saved = Number(analytics.savedIndividuals || 0);
        const unsaved = Number(analytics.unsavedIndividuals || 0);
        const groups = Number(analytics.totalGroups || 0);

        chartContactsInstance = new Chart(ctxContacts, {
            type: 'doughnut',
            data: {
                labels: ['مسجلين بالاسم في هاتفي (100% أمان)', 'أرقام غير مسجلة بالاسم', 'مجموعات الواتساب'],
                datasets: [{
                    data: [saved, unsaved, groups],
                    backgroundColor: [uiColor('success', '#1f6b47'), uiColor('muted', '#a89f8d'), uiColor('accent-hi', '#4d7f68')],
                    borderColor: uiColor('paper-2', '#fcfbf6'),
                    borderWidth: 2,
                    hoverOffset: 6
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'bottom',
                        rtl: true,
                        labels: { boxWidth: 12, padding: 14, font: { size: 11, weight: '600' } }
                    },
                    tooltip: {
                        rtl: true,
                        callbacks: {
                            label: function(context) {
                                const val = context.parsed || 0;
                                const total = saved + unsaved + groups;
                                const pct = total > 0 ? Math.round((val / total) * 100) : 0;
                                return ` ${context.label}: ${val.toLocaleString()} (${pct}%)`;
                            }
                        }
                    }
                },
                cutout: '62%'
            }
        });
    }

    // 2. Chart: Customers by Tag (Bar Chart)
    const ctxTags = document.getElementById('chartTagsBreakdown');
    if (ctxTags) {
        if (chartTagsInstance) chartTagsInstance.destroy();

        const tags = Array.isArray(analytics.tagBreakdown) ? analytics.tagBreakdown : [];
        const labels = tags.map(t => t.name);
        const counts = tags.map(t => t.count);
        const bgColors = tags.map(t => t.color || '#1e4c3c');

        chartTagsInstance = new Chart(ctxTags, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'عدد العملاء',
                    data: counts,
                    backgroundColor: bgColors,
                    borderRadius: 6,
                    maxBarThickness: 38
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: {
                        grid: { display: false },
                        ticks: { font: { size: 11, weight: '600' } }
                    },
                    y: {
                        beginAtZero: true,
                        grid: { color: uiColor('rule', 'rgba(31, 30, 26, 0.08)') },
                        ticks: { precision: 0, font: { size: 11 } }
                    }
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        rtl: true,
                        callbacks: {
                            label: function(context) {
                                return ` العملاء: ${context.parsed.y.toLocaleString()} عميل`;
                            }
                        }
                    }
                }
            }
        });
    }

    // 3. Chart: Messages Delivery Performance (Doughnut)
    const ctxDelivery = document.getElementById('chartDeliveryRate');
    if (ctxDelivery) {
        if (chartDeliveryInstance) chartDeliveryInstance.destroy();

        const sent = Number(analytics.sentLogs || 0);
        const failed = Number(analytics.failedLogs || 0);
        const total = sent + failed;
        const rate = analytics.successRate || (total > 0 ? ((sent / total) * 100).toFixed(1) : '100');

        const badgeEl = document.getElementById('chartDeliveryBadge');
        if (badgeEl) {
            badgeEl.textContent = total > 0 ? `${rate}% نسبة النجاح` : 'جاهز للإرسال';
        }

        const dataVals = total > 0 ? [sent, failed] : [1, 0];
        const colors = total > 0 ? [uiColor('success', '#1f6b47'), uiColor('error', '#a33636')] : [uiColor('rule', '#ded7c8'), uiColor('paper-2', '#fcfbf6')];
        const labels = total > 0 ? ['رسائل ناجحة', 'رسائل فشلت'] : ['لا توجد رسائل مسجلة بعد', ''];

        chartDeliveryInstance = new Chart(ctxDelivery, {
            type: 'doughnut',
            data: {
                labels: labels,
                datasets: [{
                    data: dataVals,
                    backgroundColor: colors,
                    borderColor: uiColor('paper-2', '#fcfbf6'),
                    borderWidth: 2,
                    hoverOffset: 6
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'bottom',
                        rtl: true,
                        labels: { boxWidth: 12, padding: 14, font: { size: 11, weight: '600' } }
                    },
                    tooltip: {
                        rtl: true,
                        callbacks: {
                            label: function(context) {
                                if (total === 0) return ' لم يتم إرسال رسائل بعد';
                                const val = context.parsed || 0;
                                const pct = total > 0 ? Math.round((val / total) * 100) : 0;
                                return ` ${context.label}: ${val.toLocaleString()} (${pct}%)`;
                            }
                        }
                    }
                },
                cutout: '70%'
            }
        });
    }

    // 4. Chart: Campaigns Status & Volume
    const ctxCamp = document.getElementById('chartCampaignsStatus');
    if (ctxCamp) {
        if (chartCampaignsInstance) chartCampaignsInstance.destroy();

        const camps = Array.isArray(analytics.campaignsBreakdown) ? analytics.campaignsBreakdown : [];
        const statusMap = {
            completed: { label: 'مكتملة', color: uiColor('success', '#1f6b47') },
            running: { label: 'جارية لايف', color: uiColor('accent', '#38bdf8') },
            resting: { label: 'استراحة', color: uiColor('warning', '#96620f') },
            paused: { label: 'متوقفة', color: uiColor('accent-2', '#eab308') },
            cancelled: { label: 'ملغاة', color: uiColor('error', '#a33636') },
            pending: { label: 'قيد الانتظار', color: uiColor('muted', '#78736a') }
        };

        const labels = [];
        const data = [];
        const bgColors = [];

        Object.keys(statusMap).forEach(st => {
            const found = camps.find(c => c.status === st);
            labels.push(statusMap[st].label);
            data.push(found ? found.count : 0);
            bgColors.push(statusMap[st].color);
        });

        chartCampaignsInstance = new Chart(ctxCamp, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'عدد الحملات',
                    data: data,
                    backgroundColor: bgColors,
                    borderRadius: 6,
                    maxBarThickness: 32
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    x: {
                        grid: { display: false },
                        ticks: { font: { size: 11, weight: '600' } }
                    },
                    y: {
                        beginAtZero: true,
                        grid: { color: uiColor('rule', 'rgba(31, 30, 26, 0.08)') },
                        ticks: { precision: 0, font: { size: 11 } }
                    }
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        rtl: true,
                        callbacks: {
                            label: function(context) {
                                return ` الحملات: ${context.parsed.y} حملة`;
                            }
                        }
                    }
                }
            }
        });
    }
}

// ================= TAGS =================

async function loadTags() {
    try {
        const res = await fetch(`/api/tags?accountId=${activeAccountId || 1}`);
        const data = await res.json();
        if (data.success) {
            tagsList = data.tags;
            renderTagsDropdowns();
            renderTagsManagerList();
        }
    } catch (e) {
        console.error('Error loading tags:', e);
    }
}

function renderTagsDropdowns() {
    const contactFilter = document.getElementById('contactTagFilter');
    const bulkSelect = document.getElementById('bulkTagSelect');
    const formSelect = document.getElementById('contactFormTag');
    const importSelect = document.getElementById('importDefaultTag');
    const campSelect = document.getElementById('campTargetTag');

    const filterVal = contactFilter ? contactFilter.value : 'الكل';
    if (contactFilter) contactFilter.innerHTML = '<option value="الكل">كل التصنيفات</option>';
    if (bulkSelect) bulkSelect.innerHTML = '<option value="">اختر تصنيف للتطبيق عليهم...</option>';
    if (formSelect) formSelect.innerHTML = '';
    if (importSelect) importSelect.innerHTML = '';
    if (campSelect) campSelect.innerHTML = '';

    tagsList.forEach(t => {
        if (contactFilter) contactFilter.innerHTML += `<option value="${t.name}">${t.name} (${t.contacts_count || 0})</option>`;
        if (bulkSelect) bulkSelect.innerHTML += `<option value="${t.name}">${t.name}</option>`;
        if (formSelect) formSelect.innerHTML += `<option value="${t.name}">${t.name}</option>`;
        if (importSelect) importSelect.innerHTML += `<option value="${t.name}">${t.name}</option>`;
        if (campSelect) campSelect.innerHTML += `<option value="${t.name}">${t.name} (${t.contacts_count || 0} عميل)</option>`;
    });

    if (contactFilter && filterVal) contactFilter.value = filterVal;
}

function renderTagsManagerList() {
    const container = document.getElementById('tagsManagerList');
    if (!container) return;

    if (tagsList.length === 0) {
        container.innerHTML = '<p class="text-muted text-center p-3">لا توجد تصنيفات حالياً.</p>';
        return;
    }

    let html = '';
    tagsList.forEach(t => {
        html += `
            <div class="tag-item" style="display:flex; justify-content:space-between; align-items:center; padding:10px; border-bottom:1px solid var(--color-rule);">
                <div style="display:flex; align-items:center; gap:10px;">
                    <span style="width:14px; height:14px; border-radius:50%; background-color:${t.color}; display:inline-block;"></span>
                    <strong>${escapeHtml(t.name)}</strong>
                    <span class="text-muted" style="font-size:0.8rem;">(${t.contacts_count || 0} عميل)</span>
                </div>
                ${t.name !== 'عام' ? `
                    <button class="action-btn delete" onclick="deleteTag(${t.id}, '${escapeForJs(t.name)}')" title="حذف التصنيف">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                ` : '<span class="text-muted" style="font-size:0.75rem;">افتراضي</span>'}
            </div>
        `;
    });
    container.innerHTML = html;
}

async function handleAddTag(e) {
    e.preventDefault();
    const nameInput = document.getElementById('newTagName');
    const colorInput = document.getElementById('newTagColor');

    const name = nameInput.value.trim();
    const color = colorInput.value;
    if (!name) return;

    try {
        const res = await fetch('/api/tags', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, color })
        });
        const data = await res.json();
        if (data.success) {
            showAlert('تم إضافة التصنيف بنجاح!', 'success');
            nameInput.value = '';
            loadTags();
            loadContacts(contactsData.page);
            loadAnalytics();
        } else {
            showAlert(data.error || 'حدث خطأ أثناء إضافة التصنيف', 'error');
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    }
}

async function deleteTag(id, name) {
    if (!confirm(`هل أنت متأكد من حذف التصنيف "${name}"؟ سيتم تحويل العملاء المسجلين به إلى تصنيف "عام".`)) return;
    try {
        const res = await fetch(`/api/tags/${id}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم حذف التصنيف بنجاح', 'success');
            loadTags();
            loadContacts(contactsData.page);
            loadAnalytics();
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

// ================= CONTACTS & GROUPS =================

function setContactFilterType(type, btn) {
    contactFilterType = type;
    document.querySelectorAll('.segment-btn').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    loadContacts(1);
}

function debounceContactSearch() {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
        loadContacts(1);
    }, 300);
}

async function loadContacts(page = 1) {
    const search = document.getElementById('contactSearchInput').value.trim();
    const tag = document.getElementById('contactTagFilter').value;
    const savedFilterEl = document.getElementById('contactSavedFilter');
    const savedFilter = savedFilterEl ? savedFilterEl.value : 'all';
    const messagedFilterEl = document.getElementById('contactMessagedFilter');
    const messagedFilter = messagedFilterEl ? messagedFilterEl.value : 'all';

    try {
        const query = new URLSearchParams({
            page,
            limit: contactsData.limit,
            search,
            tag: tag === 'الكل' ? '' : tag,
            filterType: contactFilterType,
            accountId: activeAccountId,
            savedFilter,
            messagedFilter
        });

        const res = await fetch(`/api/contacts?${query}`);
        const data = await res.json();

        if (data.success) {
            contactsData = data;

            // Dynamically update individual and group counts for the active scope
            const indBadge = document.getElementById('countIndividualsBadge');
            const grpBadge = document.getElementById('countGroupsBadge');
            if (indBadge && data.individualsCount !== undefined) {
                indBadge.textContent = Number(data.individualsCount).toLocaleString();
            }
            if (grpBadge && data.groupsCount !== undefined) {
                grpBadge.textContent = Number(data.groupsCount).toLocaleString();
            }

            renderContactsTable();
            renderContactsPagination();
        }
    } catch (err) {
        console.error('Error loading contacts:', err);
    }
}

function renderContactsTable() {
    const tbody = document.getElementById('contactsTableBody');
    if (contactsData.rows.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" class="text-center p-4 text-muted">
                    <i class="fa-solid fa-users-slash" style="font-size:28px; margin-bottom:8px; display:block;"></i>
                    لم يتم العثور على أي جهات اتصال أو مجموعات في هذا التحديد.
                </td>
            </tr>
        `;
        return;
    }

    let html = '';
    contactsData.rows.forEach(c => {
        const isChecked = selectedContactIds.has(c.id);
        const tagObj = tagsList.find(t => t.name === c.tag);
        const tagColor = tagObj ? tagObj.color : '#1e4c3c';
        const isGroup = c.is_group === 1;

        const sentCount = Number(c.messages_sent_count) || 0;
        let messagedBadge = '';
        if (isGroup) {
            messagedBadge = '<span class="contact-message-none">-</span>';
        } else if (sentCount === 0) {
            messagedBadge = '<span class="contact-message-status contact-message-new"><i class="fa-solid fa-sparkles"></i> عميل جديد</span>';
        } else {
            const lastTime = c.last_message_at ? new Date(c.last_message_at).toLocaleDateString('ar-EG') : '';
            messagedBadge = `<span class="contact-message-status contact-message-sent" title="أُرسل له ${sentCount} رسالة ${lastTime ? `(آخرها: ${lastTime})` : ''}"><i class="fa-solid fa-paper-plane"></i> أُرسل له (${sentCount})</span>`;
        }

        html += `
            <tr class="${isGroup ? 'contact-row-group' : ''}">
                <td>
                    <input type="checkbox" class="contact-checkbox" value="${c.id}" ${isChecked ? 'checked' : ''} onchange="toggleSelectContact(${c.id}, this)">
                </td>
                <td>
                    ${isGroup ?
                        '<span class="contact-type-badge contact-type-group"><i class="fa-solid fa-users"></i> مجموعة</span>' :
                        (c.is_saved_in_phone === 1 ?
                            '<span class="contact-type-badge contact-type-saved"><i class="fa-solid fa-address-book"></i> مسجل بالهاتف</span>' :
                            '<span class="contact-type-badge contact-type-unsaved"><i class="fa-solid fa-phone"></i> غير مسجل</span>'
                        )
                    }
                </td>
                <td><strong>${escapeHtml(c.name || (isGroup ? 'مجموعة واتساب' : 'بدون اسم'))}</strong></td>
                <td dir="ltr" class="contact-phone">${escapeHtml(c.phone)}</td>
                <td>
                    <span class="contact-account-chip">
                        ${escapeHtml(c.account_name || 'الرئيسي')}
                    </span>
                </td>
                <td>
                    <span class="tag-badge" style="background-color: ${tagColor};">
                        ${escapeHtml(c.tag || 'عام')}
                    </span>
                </td>
                <td>${messagedBadge}</td>
                <td class="text-muted" style="max-width:180px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                    ${isGroup ? `${c.group_members_count || 0} عضو` : escapeHtml(c.notes || '-')}
                </td>
                <td>
                    <div class="action-btns">
                        <button class="action-btn" onclick="showEditContactModal(${c.id})" title="تعديل">
                            <i class="fa-solid fa-pen-to-square"></i>
                        </button>
                        <button class="action-btn delete" onclick="deleteContact(${c.id})" title="حذف">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    });
    tbody.innerHTML = html;
    updateBulkBar();
}

function renderContactsPagination() {
    const container = document.getElementById('contactsPagination');
    const totalPages = Math.ceil(contactsData.total / contactsData.limit) || 1;

    let html = `
        <span>عرض صفحة ${contactsData.page} من ${totalPages} (إجمالي ${contactsData.total} سجل)</span>
        <div style="display:flex; gap:6px;">
            <button class="btn btn-sm btn-secondary" ${contactsData.page <= 1 ? 'disabled' : ''} onclick="loadContacts(${contactsData.page - 1})">
                <i class="fa-solid fa-arrow-right"></i> السابق
            </button>
            <button class="btn btn-sm btn-secondary" ${contactsData.page >= totalPages ? 'disabled' : ''} onclick="loadContacts(${contactsData.page + 1})">
                التالي <i class="fa-solid fa-arrow-left"></i>
            </button>
        </div>
    `;
    container.innerHTML = html;
}

// Bulk Selection
function toggleSelectContact(id, checkbox) {
    if (checkbox.checked) selectedContactIds.add(id);
    else selectedContactIds.delete(id);
    updateBulkBar();
}

function toggleSelectAll(selectAllCheckbox) {
    const checkboxes = document.querySelectorAll('.contact-checkbox');
    checkboxes.forEach(cb => {
        cb.checked = selectAllCheckbox.checked;
        const id = parseInt(cb.value);
        if (selectAllCheckbox.checked) selectedContactIds.add(id);
        else selectedContactIds.delete(id);
    });
    updateBulkBar();
}

function clearSelection() {
    selectedContactIds.clear();
    const selectAll = document.getElementById('selectAllCheckbox');
    if (selectAll) selectAll.checked = false;
    document.querySelectorAll('.contact-checkbox').forEach(cb => cb.checked = false);
    updateBulkBar();
}

function updateBulkBar() {
    const bar = document.getElementById('bulkActionsBar');
    const countEl = document.getElementById('selectedContactsCount');
    const count = selectedContactIds.size;

    countEl.textContent = count;
    bar.style.display = count > 0 ? 'flex' : 'none';
}

async function applyBulkTag() {
    const tag = document.getElementById('bulkTagSelect').value;
    if (!tag) {
        showAlert('يرجى اختيار تصنيف أولاً لتطبيقه!', 'warning');
        return;
    }
    if (selectedContactIds.size === 0) return;

    try {
        const res = await fetch('/api/contacts/bulk-tag', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ids: Array.from(selectedContactIds),
                tag
            })
        });
        const data = await res.json();
        if (data.success) {
            showAlert(`تم بنجاح تغيير تصنيف ${data.count} جهة إلى "${tag}"`, 'success');
            clearSelection();
            loadContacts(contactsData.page);
            loadTags();
            loadAnalytics();
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

function createCampaignForSelected() {
    if (selectedContactIds.size === 0) return;
    showCreateCampaignModal();
    showAlert(`تم تحديد ${selectedContactIds.size} جهة اتصال للحملة`, 'info');
}

// Add/Edit Contact
function showAddContactModal() {
    document.getElementById('contactModalTitle').textContent = 'إضافة جهة اتصال جديدة';
    document.getElementById('contactEditId').value = '';
    document.getElementById('contactFormName').value = '';
    document.getElementById('contactFormPhone').value = '';
    document.getElementById('contactFormNotes').value = '';
    document.getElementById('contactFormAccount').value = activeAccountId || 1;
    openModal('contactModal');
}

function showEditContactModal(id) {
    const contact = contactsData.rows.find(c => c.id === id);
    if (!contact) return;

    document.getElementById('contactModalTitle').textContent = 'تعديل البيانات';
    document.getElementById('contactEditId').value = contact.id;
    document.getElementById('contactFormName').value = contact.name || '';
    document.getElementById('contactFormPhone').value = contact.phone || '';
    document.getElementById('contactFormTag').value = contact.tag || 'عام';
    document.getElementById('contactFormNotes').value = contact.notes || '';
    document.getElementById('contactFormAccount').value = contact.account_id || 1;
    openModal('contactModal');
}

async function handleSaveContact(e) {
    e.preventDefault();
    const id = document.getElementById('contactEditId').value;
    const account_id = document.getElementById('contactFormAccount').value;
    const name = document.getElementById('contactFormName').value.trim();
    const phone = document.getElementById('contactFormPhone').value.trim();
    const tag = document.getElementById('contactFormTag').value;
    const notes = document.getElementById('contactFormNotes').value.trim();

    try {
        let res;
        if (id) {
            res = await fetch(`/api/contacts/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, phone, tag, notes })
            });
        } else {
            res = await fetch('/api/contacts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ account_id, name, phone, tag, notes })
            });
        }
        const data = await res.json();
        if (data.success) {
            showAlert('تم حفظ البيانات بنجاح!', 'success');
            closeModal('contactModal');
            loadContacts(contactsData.page);
            loadTags();
            loadAnalytics();
            loadAccounts();
        } else {
            showAlert(data.error || 'حدث خطأ', 'error');
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    }
}

async function deleteContact(id) {
    if (!confirm('هل أنت متأكد من رغبتك في حذف هذا السجل؟')) return;
    try {
        const res = await fetch(`/api/contacts/${id}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم الحذف بنجاح', 'success');
            loadContacts(contactsData.page);
            loadTags();
            loadAnalytics();
            loadAccounts();
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

// ================= EXCEL / CSV IMPORT =================

function showImportModal() {
    parsedImportContacts = [];
    document.getElementById('excelFileInput').value = '';
    document.getElementById('importPreviewArea').style.display = 'none';
    document.getElementById('btnConfirmImport').disabled = true;
    document.getElementById('importAccountSelect').value = activeAccountId || 1;
    openModal('importModal');
}

function handleExcelUpload(e) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(event) {
        try {
            const data = new Uint8Array(event.target.result);
            const workbook = XLSX.read(data, { type: 'array' });
            const firstSheet = workbook.SheetNames[0];
            const rows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet]);

            if (rows.length === 0) {
                showAlert('الملف فارغ أو لم يتم العثور على بيانات صالحة!', 'warning');
                return;
            }

            parsedImportContacts = rows;
            renderImportPreview(rows);
        } catch (err) {
            showAlert('حدث خطأ أثناء قراءة الملف: ' + err.message, 'error');
        }
    };
    reader.readAsArrayBuffer(file);
}

function renderImportPreview(rows) {
    const previewArea = document.getElementById('importPreviewArea');
    const countEl = document.getElementById('importCountPreview');
    const tableContainer = document.getElementById('importPreviewTable');
    const confirmBtn = document.getElementById('btnConfirmImport');

    countEl.textContent = rows.length;
    previewArea.style.display = 'block';
    confirmBtn.disabled = false;

    const sample = rows.slice(0, 5);
    let html = '<table style="width:100%; border-collapse:collapse;"><thead><tr style="color:var(--color-muted); font-size:0.75rem;">';
    const keys = Object.keys(sample[0]);
    keys.forEach(k => html += `<th style="padding:4px 8px; border-bottom:1px solid #334155;">${k}</th>`);
    html += '</tr></thead><tbody>';

    sample.forEach(r => {
        html += '<tr style="border-bottom:1px solid var(--color-rule);">';
        keys.forEach(k => html += `<td style="padding:4px 8px;">${r[k] !== undefined ? r[k] : ''}</td>`);
        html += '</tr>';
    });
    html += '</tbody></table>';

    if (rows.length > 5) {
        html += `<p class="text-muted text-center mt-2" style="font-size:0.75rem;">... والمزيد (${rows.length - 5} عميل آخر)</p>`;
    }

    tableContainer.innerHTML = html;
}

async function executeImport() {
    if (parsedImportContacts.length === 0) return;
    const accountId = document.getElementById('importAccountSelect').value;
    const defaultTag = document.getElementById('importDefaultTag').value || 'عام';
    const confirmBtn = document.getElementById('btnConfirmImport');

    confirmBtn.disabled = true;
    confirmBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جاري الاستيراد...';

    try {
        const res = await fetch('/api/contacts/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                accountId,
                contacts: parsedImportContacts,
                defaultTag
            })
        });
        const data = await res.json();
        if (data.success) {
            showAlert(`تم بنجاح استيراد وإضافة ${data.count} عميل!`, 'success');
            closeModal('importModal');
            loadContacts(1);
            loadTags();
            loadAnalytics();
            loadAccounts();
        } else {
            showAlert(data.error || 'فشل الاستيراد', 'error');
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    } finally {
        confirmBtn.disabled = false;
        confirmBtn.innerHTML = '<i class="fa-solid fa-check"></i> تأكيد وحفظ في النظام';
    }
}

// ================= DEDICATED GROUPS HUB =================

let groupsList = [];
let groupsStats = { total_groups: 0, total_members: 0 };
let selectedGroupIds = new Set();
let groupsActiveAccountId = 1;
let groupsSearchDebounceTimer = null;

async function loadGroups(search = '') {
    try {
        const queryParams = new URLSearchParams();
        const accId = Number(groupsActiveAccountId || activeAccountId || 1);
        queryParams.append('accountId', accId);
        if (search) {
            queryParams.append('search', search);
        }

        const res = await fetch(`/api/groups?${queryParams.toString()}`);
        const data = await res.json();
        if (data.success) {
            groupsList = data.groups || [];
            groupsStats = data.stats || { total_groups: 0, total_members: 0 };
            renderGroupsStats();
            renderGroupsAccountPills();
            renderGroupsTable();
        }
    } catch (err) {
        console.error('Error loading groups:', err);
    }
}

function renderGroupsStats() {
    const totalEl = document.getElementById('statGroupsTotal');
    const membersEl = document.getElementById('statGroupsMembersTotal');
    const avgEl = document.getElementById('statGroupsAvgMembers');
    const navCountEl = document.getElementById('navGroupsCount');

    const total = groupsStats.total_groups || groupsList.length || 0;
    const members = groupsStats.total_members || 0;
    const avg = total > 0 ? Math.round(members / total) : 0;

    if (totalEl) totalEl.textContent = total.toLocaleString();
    if (membersEl) membersEl.textContent = members.toLocaleString();
    if (avgEl) avgEl.textContent = `${avg.toLocaleString()} عضو / جروب`;
    if (navCountEl) navCountEl.textContent = total;
}

// The number's own WhatsApp photo, with the WhatsApp logo as a fallback.
function waNumberAvatar(acc) {
    const pic = acc && (acc.profile_pic_url || acc.profilePicUrl);
    if (!pic) return '<span class="wa-number-avatar"><i class="fa-brands fa-whatsapp"></i></span>';
    return `<span class="wa-number-avatar">
        <img src="${escapeHtml(pic)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid';">
        <i class="fa-brands fa-whatsapp" style="display:none;"></i>
    </span>`;
}

function renderGroupsAccountPills() {
    const container = document.getElementById('groupsAccountPillsBar');
    if (!container) return;

    let html = '';
    const currentAccId = Number(groupsActiveAccountId || activeAccountId || 1);

    accountsList.forEach(acc => {
        const isActive = currentAccId === Number(acc.id);
        const statusClass = acc.isConnected ? 'online' : 'offline';
        html += `
            <button type="button" class="groups-account-pill ${isActive ? 'active' : ''}" onclick="switchGroupsAccount(${acc.id})" title="${acc.isConnected ? 'متصل' : 'غير متصل'}">
                ${waNumberAvatar(acc)}
                <span class="groups-account-meta">
                    <strong>${escapeHtml(acc.name)}</strong>
                    <small dir="ltr">${acc.phone ? escapeHtml(acc.phone) : 'غير مربوط برقم'}</small>
                    <span class="groups-account-count"><i class="fa-solid fa-users"></i> ${Number(acc.groups_count || 0).toLocaleString()} جروب</span>
                </span>
                <span class="pill-dot ${statusClass}"></span>
            </button>
        `;
    });

    container.innerHTML = html;

    const titleEl = document.getElementById('groupsAccountTitle');
    if (titleEl) {
        const acc = accountsList.find(a => a.id === currentAccId);
        titleEl.textContent = acc ? `— بتشوف مجموعات: ${acc.name}` : '';
    }
}

function switchGroupsAccount(accountId) {
    const accId = Number(accountId || 1);
    groupsActiveAccountId = accId;
    selectedGroupIds.clear();
    updateSelectedGroupsUI();
    const activeSelect = document.getElementById('activeAccountSelect');
    if (activeSelect) activeSelect.value = accId;
    handleAccountSwitch(accId);
}

function onGroupsSearchInput(val) {
    clearTimeout(groupsSearchDebounceTimer);
    groupsSearchDebounceTimer = setTimeout(() => {
        loadGroups(val.trim());
    }, 250);
}

function renderGroupsTable() {
    const tbody = document.getElementById('groupsTableBody');
    if (!tbody) return;

    if (groupsList.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" class="text-center p-5 text-muted">
                    <i class="fa-solid fa-comments" style="font-size:32px; color:var(--cyan); margin-bottom:10px;"></i>
                    <p style="font-size:1rem; font-weight:600;">لا توجد مجموعات مسجلة لهذا الحساب حالياً.</p>
                    <p style="font-size:0.85rem;">اضغط على زر "تحديث ومزامنة المجموعات" بالأعلى لجلب كافة الجروبات من الواتساب.</p>
                </td>
            </tr>
        `;
        return;
    }

    let html = '';
    groupsList.forEach(g => {
        const isChecked = selectedGroupIds.has(g.id);
        const membersCount = g.group_members_count || 0;
        const groupObj = JSON.stringify({
            id: g.id,
            account_id: g.account_id,
            name: g.name,
            jid: g.jid,
            account_name: g.account_name,
            group_members_count: g.group_members_count
        }).replace(/"/g, '&quot;');

        html += `
            <tr class="${isChecked ? 'row-selected' : ''}">
                <td>
                    <input type="checkbox" class="group-checkbox" value="${g.id}" ${isChecked ? 'checked' : ''} onchange="toggleGroupSelect(${g.id}, this)">
                </td>
                <td>
                    <div class="group-name-cell">
                        <div class="group-avatar-icon">
                            <i class="fa-solid fa-users"></i>
                        </div>
                        <div>
                            <strong style="color:var(--color-ink); font-size:0.95rem;">${escapeHtml(g.name || 'مجموعة واتساب')}</strong>
                            <div style="font-size:0.75rem; color:var(--color-muted);">${escapeHtml(g.tag || 'مجموعة واتساب')}</div>
                        </div>
                    </div>
                </td>
                <td>
                    <div class="group-account-cell">
                        ${waNumberAvatar(accountsList.find(a => Number(a.id) === Number(g.account_id)))}
                        <span class="group-account-meta">
                            <strong>${escapeHtml(g.account_name || 'الرقم الرئيسي')}</strong>
                            <small dir="ltr">${escapeHtml(g.account_phone || '')}</small>
                        </span>
                    </div>
                </td>
                <td>
                    <span class="badge-members">
                        <i class="fa-solid fa-user-group"></i> ${membersCount.toLocaleString()} عضو
                    </span>
                </td>
                <td>
                    <code style="font-size:0.75rem; color:var(--color-ink-2); direction:ltr; display:inline-block;">${escapeHtml(g.jid)}</code>
                </td>
                <td>
                    <div class="action-btns">
                        <button class="btn btn-sm btn-primary" onclick="openGroupDirectSendModal(${groupObj})" title="إرسال رسالة مباشرة لهذا الجروب">
                            <i class="fa-solid fa-paper-plane"></i> إرسال للجروب
                        </button>
                        <button class="btn btn-sm btn-outline" onclick="createCampaignForSingleGroup(${groupObj})" title="إطلاق حملة مخصصة لهذا الجروب">
                            <i class="fa-solid fa-bullhorn"></i> حملة
                        </button>
                    </div>
                </td>
            </tr>
        `;
    });

    tbody.innerHTML = html;
}

function toggleSelectAllGroups(mainCheckbox) {
    const isChecked = mainCheckbox.checked;
    groupsList.forEach(g => {
        if (isChecked) selectedGroupIds.add(g.id);
        else selectedGroupIds.delete(g.id);
    });
    updateSelectedGroupsUI();
    renderGroupsTable();
}

function toggleGroupSelect(id, checkbox) {
    if (checkbox.checked) {
        selectedGroupIds.add(id);
    } else {
        selectedGroupIds.delete(id);
    }
    updateSelectedGroupsUI();
}

function updateSelectedGroupsUI() {
    const btn = document.getElementById('btnGroupSelectedBroadcast');
    const countEl = document.getElementById('selectedGroupsCount');
    const selectAllCb = document.getElementById('selectAllGroupsCheckbox');

    if (btn && countEl) {
        if (selectedGroupIds.size > 0) {
            btn.style.display = 'inline-flex';
            countEl.textContent = selectedGroupIds.size;
        } else {
            btn.style.display = 'none';
        }
    }

    if (selectAllCb && groupsList.length > 0) {
        selectAllCb.checked = selectedGroupIds.size === groupsList.length;
    }
}

function broadcastToAllGroups() {
    showCreateCampaignModal();
    const targetTypeSelect = document.getElementById('campTargetType');
    if (targetTypeSelect) {
        targetTypeSelect.value = 'groups';
        toggleCampaignTargetUI();
    }
    const accSelect = document.getElementById('campAccountSelect');
    if (accSelect) {
        accSelect.value = groupsActiveAccountId || activeAccountId || 1;
    }
    const titleInput = document.getElementById('campTitle');
    if (titleInput) {
        titleInput.value = 'منشور وحملة عامة لكافة مجموعات هذا الرقم';
    }
}

function createCampaignForSelectedGroups() {
    if (selectedGroupIds.size === 0) return;
    showCreateCampaignModal();
    const targetTypeSelect = document.getElementById('campTargetType');
    if (targetTypeSelect) {
        targetTypeSelect.value = 'selected';
        toggleCampaignTargetUI();
    }
    selectedContactIds = new Set(selectedGroupIds);
    const titleInput = document.getElementById('campTitle');
    if (titleInput) {
        titleInput.value = `حملة مخصصة لـ ${selectedGroupIds.size} مجموعات مختارة`;
    }
    showAlert(`تم اختيار ${selectedGroupIds.size} مجموعة للحملة بنجاح!`, 'info');
}

function createCampaignForSingleGroup(group) {
    showCreateCampaignModal();
    const targetTypeSelect = document.getElementById('campTargetType');
    if (targetTypeSelect) {
        targetTypeSelect.value = 'selected';
        toggleCampaignTargetUI();
    }
    selectedContactIds = new Set([group.id]);
    const accSelect = document.getElementById('campAccountSelect');
    if (accSelect && group.account_id) {
        accSelect.value = group.account_id;
    }
    const titleInput = document.getElementById('campTitle');
    if (titleInput) {
        titleInput.value = `حملة لمجموعة: ${group.name}`;
    }
}

async function syncGroupsLive() {
    try {
        showAlert('جاري جلب وتحديث مجموعات الواتساب من الهاتف...', 'info');
        const res = await fetch('/api/groups/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId: groupsActiveAccountId })
        });
        const data = await res.json();
        if (data.success) {
            showAlert(`تمت مزامنة المجموعات بنجاح! تم تحديث ${data.count} مجموعة.`, 'success');
            loadGroups();
            loadAccounts();
            loadAnalytics();
        } else {
            showAlert(data.error || 'فشلت المزامنة', 'error');
        }
    } catch (e) {
        showAlert('خطأ أثناء المزامنة: ' + e.message, 'error');
    }
}

function openGroupDirectSendModal(group) {
    document.getElementById('gSendGroupId').value = group.id;
    document.getElementById('gSendAccountId').value = group.account_id;
    document.getElementById('gSendGroupJid').value = group.jid;
    document.getElementById('gSendGroupName').textContent = group.name || 'مجموعة واتساب';
    document.getElementById('gSendAccountName').textContent = `الرقم: ${group.account_name || 'الرئيسي'}`;
    document.getElementById('gSendMembersCount').textContent = `${(group.group_members_count || 0).toLocaleString()} عضو`;
    document.getElementById('gSendMessageText').value = '';

    openModal('groupDirectSendModal');
}

async function handleSendGroupDirect(e) {
    e.preventDefault();
    const account_id = document.getElementById('gSendAccountId').value;
    const phone = document.getElementById('gSendGroupJid').value;
    const message = document.getElementById('gSendMessageText').value.trim();
    const media_path = document.getElementById('groupMediaPath') ? document.getElementById('groupMediaPath').value : null;
    const submitBtn = document.getElementById('btnSubmitGroupSend');

    if (!message && !media_path) return showAlert('يرجى كتابة نص الرسالة أو إرفاق صورة أولاً', 'error');

    try {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جاري الإرسال للجروب...';

        const res = await fetch('/api/send-direct', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account_id, phone, message, media_path })
        });
        const data = await res.json();
        if (data.success) {
            showAlert('تم إرسال الرسالة إلى المجموعة بنجاح!', 'success');
            removeUploadedMedia('groupMediaInput', 'groupMediaPreview', 'groupMediaPath', 'groupMediaPlaceholder');
            closeModal('groupDirectSendModal');
            loadLogs();
        } else {
            showAlert(data.error || 'فشل إرسال الرسالة للمجموعة', 'error');
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> إرسال الآن للجروب';
    }
}

function insertEmoji(textareaId, emoji) {
    const el = document.getElementById(textareaId);
    if (!el) return;
    const start = el.selectionStart !== undefined ? el.selectionStart : el.value.length;
    const end = el.selectionEnd !== undefined ? el.selectionEnd : el.value.length;
    el.value = el.value.substring(0, start) + emoji + el.value.substring(end);
    el.selectionStart = el.selectionEnd = start + emoji.length;
    el.focus();
}

// ================= MESSAGE SEQUENCES =================

async function loadSequences() {
    try {
        const res = await fetch('/api/sequences');
        const data = await res.json();
        if (data.success) {
            sequencesList = data.sequences;
            renderSequencesMenu();
            renderCampaignSequenceDropdown();

            if (activeSequenceId) {
                viewSequence(activeSequenceId);
            }
        }
    } catch (e) {
        console.error('Error loading sequences:', e);
    }
}

function renderSequencesMenu() {
    const container = document.getElementById('sequencesListContainer');
    if (!container) return;

    if (sequencesList.length === 0) {
        container.innerHTML = '<p class="text-muted text-center p-3">لا توجد سلاسل حتى الآن. اضغط على "+ سلسلة جديدة" للبدء.</p>';
        return;
    }

    let html = '';
    sequencesList.forEach(s => {
        const isActive = s.id === activeSequenceId;
        html += `
            <div class="seq-item ${isActive ? 'active' : ''}" onclick="viewSequence(${s.id})">
                <h4>${escapeHtml(s.name)}</h4>
                <p>${s.message_count || 0} رسائل • ${escapeHtml(s.description || 'بدون وصف')}</p>
            </div>
        `;
    });
    container.innerHTML = html;
}

function renderCampaignSequenceDropdown() {
    const campSelect = document.getElementById('campSequenceSelect');
    if (!campSelect) return;
    campSelect.innerHTML = '';
    sequencesList.forEach(s => {
        campSelect.innerHTML += `<option value="${s.id}">${escapeHtml(s.name)} (${s.message_count || 0} رسائل بالترتيب)</option>`;
    });
}

function showCreateSequenceModal() {
    document.getElementById('seqFormName').value = '';
    document.getElementById('seqFormDesc').value = '';
    openModal('sequenceModal');
}

async function handleCreateSequence(e) {
    e.preventDefault();
    const name = document.getElementById('seqFormName').value.trim();
    const description = document.getElementById('seqFormDesc').value.trim();

    try {
        const res = await fetch('/api/sequences', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, description })
        });
        const data = await res.json();
        if (data.success) {
            showAlert('تم إنشاء السلسلة بنجاح!', 'success');
            closeModal('sequenceModal');
            activeSequenceId = data.id;
            loadSequences();
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    }
}

async function viewSequence(id) {
    activeSequenceId = id;
    renderSequencesMenu();

    try {
        const res = await fetch(`/api/sequences/${id}`);
        const data = await res.json();
        if (data.success) {
            renderSequenceDetail(data.sequence);
        }
    } catch (err) {
        showAlert('خطأ أثناء جلب السلسلة: ' + err.message, 'error');
    }
}

function renderSequenceDetail(seq) {
    document.getElementById('noSequenceSelected').style.display = 'none';
    const activeView = document.getElementById('sequenceActiveView');
    activeView.style.display = 'block';

    document.getElementById('currentSeqTitle').textContent = seq.name;
    document.getElementById('currentSeqDesc').textContent = seq.description || 'بدون وصف إضافي';

    const container = document.getElementById('sequenceMessagesContainer');
    const messages = seq.messages || [];

    if (messages.length === 0) {
        container.innerHTML = `
            <div class="text-center p-4 text-muted" style="border: 2px dashed var(--color-rule-strong); border-radius:12px;">
                <i class="fa-regular fa-comment-dots" style="font-size:32px; margin-bottom:8px; display:block;"></i>
                هذه السلسلة لا تحتوي على أي رسائل بعد. اضغط على "إضافة رسالة للسلسلة" لإضافة أول رسالة!
            </div>
        `;
        return;
    }

    let html = '';
    messages.forEach((m, index) => {
        const isFirst = index === 0;
        const isLast = index === messages.length - 1;

        html += `
            <div class="seq-msg-card" data-id="${m.id}">
                <div class="seq-msg-header">
                    <div style="display:flex; align-items:center; gap:10px;">
                        <span class="seq-order-badge">الرسالة #${m.order_index} في الترتيب</span>
                        <span class="seq-delay-badge">
                            <i class="fa-regular fa-clock"></i> 
                            ${m.delay_minutes > 0 ? `ترسل بعد ${m.delay_minutes} دقيقة من الرسالة السابقة` : 'ترسل فوراً'}
                        </span>
                    </div>
                    <div class="action-btns">
                        <button class="action-btn" ${isFirst ? 'disabled style="opacity:0.3; cursor:not-allowed;"' : ''} onclick="moveMessageOrder(${seq.id}, ${index}, 'up')" title="تحريك لأعلى في الترتيب">
                            <i class="fa-solid fa-arrow-up"></i>
                        </button>
                        <button class="action-btn" ${isLast ? 'disabled style="opacity:0.3; cursor:not-allowed;"' : ''} onclick="moveMessageOrder(${seq.id}, ${index}, 'down')" title="تحريك لأسفل في الترتيب">
                            <i class="fa-solid fa-arrow-down"></i>
                        </button>
                        <button class="action-btn" onclick="showEditMessageModal(${m.id}, '${escapeForJs(m.content)}', ${m.delay_minutes})" title="تعديل">
                            <i class="fa-solid fa-pen-to-square"></i>
                        </button>
                        <button class="action-btn delete" onclick="deleteSeqMessage(${m.id})" title="حذف">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    </div>
                </div>
                <div class="seq-msg-body">${escapeHtml(m.content)}</div>
            </div>
        `;
    });
    container.innerHTML = html;
}

async function moveMessageOrder(sequenceId, currentIndex, direction) {
    try {
        const res = await fetch(`/api/sequences/${sequenceId}`);
        const data = await res.json();
        if (!data.success) return;

        const messages = data.sequence.messages;
        const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;

        if (targetIndex < 0 || targetIndex >= messages.length) return;

        const temp = messages[currentIndex];
        messages[currentIndex] = messages[targetIndex];
        messages[targetIndex] = temp;

        const orderedIds = messages.map(m => m.id);

        const reorderRes = await fetch(`/api/sequences/${sequenceId}/reorder`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ messageIds: orderedIds })
        });
        const reorderData = await reorderRes.json();
        if (reorderData.success) {
            showAlert('تم تعديل ترتيب الرسائل بنجاح!', 'success');
            viewSequence(sequenceId);
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    }
}

function showAddMessageModal() {
    document.getElementById('seqMessageModalTitle').textContent = 'إضافة رسالة إلى السلسلة';
    document.getElementById('editSeqMessageId').value = '';
    document.getElementById('seqMsgContent').value = '';
    document.getElementById('seqMsgDelay').value = 0;
    openModal('seqMessageModal');
}

function showEditMessageModal(id, content, delay) {
    document.getElementById('seqMessageModalTitle').textContent = 'تعديل محتوى الرسالة';
    document.getElementById('editSeqMessageId').value = id;
    document.getElementById('seqMsgContent').value = content;
    document.getElementById('seqMsgDelay').value = delay || 0;
    openModal('seqMessageModal');
}

async function handleSaveSeqMessage(e) {
    e.preventDefault();
    const id = document.getElementById('editSeqMessageId').value;
    const content = document.getElementById('seqMsgContent').value.trim();
    const delay_minutes = parseInt(document.getElementById('seqMsgDelay').value) || 0;

    if (!activeSequenceId) return;

    try {
        let res;
        if (id) {
            res = await fetch(`/api/sequences/messages/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content, delay_minutes })
            });
        } else {
            res = await fetch(`/api/sequences/${activeSequenceId}/messages`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content, delay_minutes })
            });
        }
        const data = await res.json();
        if (data.success) {
            showAlert('تم حفظ الرسالة بنجاح!', 'success');
            closeModal('seqMessageModal');
            loadSequences();
            viewSequence(activeSequenceId);
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    }
}

async function deleteSeqMessage(messageId) {
    if (!confirm('هل أنت متأكد من حذف هذه الرسالة من السلسلة؟')) return;
    try {
        const res = await fetch(`/api/sequences/messages/${messageId}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم حذف الرسالة', 'success');
            loadSequences();
            viewSequence(activeSequenceId);
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function deleteCurrentSequence() {
    if (!activeSequenceId) return;
    if (!confirm('هل أنت متأكد من حذف هذه السلسلة بالكامل؟')) return;
    try {
        const res = await fetch(`/api/sequences/${activeSequenceId}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم حذف السلسلة بنجاح', 'success');
            activeSequenceId = null;
            document.getElementById('sequenceActiveView').style.display = 'none';
            document.getElementById('noSequenceSelected').style.display = 'block';
            loadSequences();
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

function insertVariable(variable) {
    const textarea = document.getElementById('seqMsgContent');
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = textarea.value;
    textarea.value = text.substring(0, start) + variable + text.substring(end);
    textarea.focus();
    textarea.selectionStart = textarea.selectionEnd = start + variable.length;
}

// ================= CAMPAIGNS & SCHEDULING =================

async function loadCampaigns() {
    try {
        const query = `?accountId=${activeAccountId || 1}`;
        const res = await fetch(`/api/campaigns${query}`);
        const data = await res.json();
        if (data.success) {
            campaignsList = data.campaigns;
            renderCampaignsGrid();
            renderOverviewRecentCampaigns();
        }
    } catch (e) {
        console.error('Error loading campaigns:', e);
    }
}

function renderCampaignsGrid() {
    const container = document.getElementById('campaignsContainer');
    if (!container) return;

    if (campaignsList.length === 0) {
        container.innerHTML = `
            <div class="card text-center p-5 text-muted" style="grid-column: 1 / -1;">
                <i class="fa-solid fa-paper-plane" style="font-size:36px; margin-bottom:12px; color:var(--primary);"></i>
                <h3>لا توجد حملات منشأة بعد</h3>
                <p>اضغط على زر "إنشاء وجدولة حملة جديدة" بالأعلى لإطلاق أول حملة مع نظام الأمان والراحة.</p>
            </div>
        `;
        return;
    }

    let html = '';
    campaignsList.forEach(camp => {
        const total = camp.total_targets || 0;
        const sent = camp.sent_count || 0;
        const failed = camp.failed_count || 0;
        const percent = total > 0 ? Math.round(((sent + failed) / total) * 100) : 0;

        const statusLabels = {
            pending: 'قيد الانتظار',
            running: 'جاري الإرسال لايف',
            resting: 'في فترة راحة أمان',
            paused: 'متوقفة مؤقتاً',
            completed: 'مكتملة بنجاح',
            cancelled: 'ملغاة'
        };

        let targetLabel = 'كل الأفراد';
        if (camp.target_type === 'tag') targetLabel = `تصنيف: ${camp.target_tag}`;
        else if (camp.target_type === 'groups') targetLabel = 'كل مجموعات الواتساب';
        else if (camp.target_type === 'selected') targetLabel = 'أفراد محددين';

        const accountDisplay = camp.is_rotation 
            ? '<span class="badge-rotation"><i class="fa-solid fa-arrows-rotate"></i> تدوير متوازن بين الأرقام</span>'
            : `<strong>${escapeHtml(camp.account_name || 'الرئيسي')}</strong>`;

        html += `
            <div class="campaign-card" id="campCard-${camp.id}">
                <div>
                    <div class="flex-between mb-3">
                        <div>
                            <h3 style="color:var(--color-ink); font-size:1.05rem;">${escapeHtml(camp.title)}</h3>
                            <span class="subtitle"><i class="fa-solid fa-sim-card text-emerald"></i> من رقم: ${accountDisplay} • ${targetLabel}</span>
                        </div>
                        <span class="status-badge ${camp.status}" id="campStatusBadge-${camp.id}">
                            ${statusLabels[camp.status] || camp.status}
                        </span>
                    </div>

                    <div style="font-size:0.85rem; color:var(--color-ink-2); margin-bottom:6px;">
                        <i class="fa-solid fa-layer-group text-blue"></i> ${escapeHtml(camp.sequence_name || 'رسالة مخصصة')}
                    </div>

                    <div id="campRestingBox-${camp.id}" style="display:${camp.status === 'resting' ? 'block' : 'none'}; background:var(--tint-accent2-soft); border:1px solid var(--color-warning); padding:6px 10px; border-radius:6px; font-size:0.8rem; color:var(--color-warning); margin-bottom:8px;">
                        <i class="fa-solid fa-bed"></i> <span id="campRestingText-${camp.id}">فترة استراحة لحماية الرقم...</span>
                    </div>

                    <div class="campaign-progress-bar">
                        <div class="campaign-progress-fill" id="campProgressFill-${camp.id}" style="width: ${percent}%;"></div>
                    </div>

                    <div class="flex-between mb-3" style="font-size:0.8rem; color:var(--color-muted);">
                        <span>تم الإرسال: <strong id="campSentCount-${camp.id}" class="text-emerald">${sent}</strong> / ${total}</span>
                        <span>فشل: <strong class="text-orange" id="campFailedCount-${camp.id}">${failed}</strong></span>
                        <span id="campPercent-${camp.id}">${percent}%</span>
                    </div>

                    <div style="font-size:0.75rem; color:var(--color-muted); margin-bottom:12px;">
                        <i class="fa-regular fa-clock"></i> الموعد: ${new Date(camp.scheduled_at).toLocaleString('ar-EG')} • استراحة كل ${camp.batch_size || 15} رسائل لمدة ${camp.rest_minutes || 5} دقائق
                    </div>
                </div>

                <div class="action-btns mt-2" style="border-top:1px solid var(--color-rule); padding-top:10px; display:flex; gap:8px; flex-wrap:wrap;">
                    ${camp.status === 'running' || camp.status === 'resting' ? `
                        <button class="btn btn-sm btn-secondary" onclick="pauseCampaign(${camp.id})">
                            <i class="fa-solid fa-pause"></i> إيقاف مؤقت
                        </button>
                    ` : ''}

                    ${camp.status === 'paused' ? `
                        <button class="btn btn-sm btn-primary" onclick="resumeCampaign(${camp.id})">
                            <i class="fa-solid fa-play"></i> استئناف
                        </button>
                    ` : ''}

                    ${camp.status === 'pending' ? `
                        <button class="btn btn-sm btn-primary" onclick="runCampaignNow(${camp.id})">
                            <i class="fa-solid fa-bolt"></i> إطلاق الآن
                        </button>
                    ` : ''}

                    ${camp.status === 'running' || camp.status === 'pending' || camp.status === 'paused' || camp.status === 'resting' ? `
                        <button class="btn btn-sm btn-outline-danger" onclick="cancelCampaign(${camp.id})">
                            <i class="fa-solid fa-ban"></i> إلغاء
                        </button>
                    ` : ''}

                    <button class="btn btn-sm btn-outline-danger" onclick="deleteCampaignPrompt(${camp.id})" title="حذف الحملة نهائياً">
                        <i class="fa-solid fa-trash-can"></i> حذف الحملة
                    </button>
                </div>
            </div>
        `;
    });

    container.innerHTML = html;
}

function renderOverviewRecentCampaigns() {
    const container = document.getElementById('overviewRecentCampaigns');
    if (!container) return;

    if (campaignsList.length === 0) {
        container.innerHTML = '<p class="empty-state">لا توجد حملات مجدولة حتى الآن.</p>';
        return;
    }

    const recent = campaignsList.slice(0, 4);
    let html = '<div style="display:flex; flex-direction:column; gap:10px;">';
    recent.forEach(c => {
        const accText = c.is_rotation ? 'تدوير بين الأرقام' : escapeHtml(c.account_name || 'الرقم الرئيسي');
        html += `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:9px 14px; background:var(--color-paper-0); border-radius:8px; border:1px solid var(--color-rule);">
                <div>
                    <strong style="font-size:0.9rem; color:var(--color-ink);">${escapeHtml(c.title)}</strong>
                    <div style="font-size:0.75rem; color:var(--color-muted);">${new Date(c.scheduled_at).toLocaleDateString('ar-EG')} • عبر: ${accText} • ${c.sent_count || 0} / ${c.total_targets || 0} مرسلة</div>
                </div>
                <span class="status-badge ${c.status}" style="font-size:0.7rem;">${c.status}</span>
            </div>
        `;
    });
    html += '</div>';
    container.innerHTML = html;
}

function updateCampaignProgressUI(data) {
    const fill = document.getElementById(`campProgressFill-${data.campaignId}`);
    const sentEl = document.getElementById(`campSentCount-${data.campaignId}`);
    const failedEl = document.getElementById(`campFailedCount-${data.campaignId}`);
    const percentEl = document.getElementById(`campPercent-${data.campaignId}`);

    if (fill) fill.style.width = `${data.percent}%`;
    if (sentEl) sentEl.textContent = data.sentCount;
    if (failedEl) failedEl.textContent = data.failedCount;
    if (percentEl) percentEl.textContent = `${data.percent}%`;

    // Real-time update to the prominent live banner
    if (!currentActiveCampaign || currentActiveCampaign.id === Number(data.campaignId)) {
        currentActiveCampaign = {
            id: Number(data.campaignId),
            title: data.title || (currentActiveCampaign ? currentActiveCampaign.title : ''),
            account_name: data.accountName || (currentActiveCampaign ? currentActiveCampaign.account_name : ''),
            status: 'running',
            total_targets: data.total,
            sent_count: data.sentCount,
            failed_count: data.failedCount
        };
        renderActiveCampaignBanner(currentActiveCampaign);
    }
}

function updateCampaignRestingUI(data) {
    const mins = Math.floor(data.remainingSeconds / 60);
    const secs = data.remainingSeconds % 60;
    const timeFormatted = `${mins}:${secs < 10 ? '0' : ''}${secs}`;

    const restingWrapper = document.getElementById('bannerRestingCountdownWrapper');
    const restingText = document.getElementById('bannerRestingCountdownText');
    if (restingWrapper) restingWrapper.style.display = 'inline-flex';
    if (restingText) restingText.textContent = `متبقي في الاستراحة ${timeFormatted}`;

    const box = document.getElementById(`campRestingBox-${data.campaignId}`);
    const text = document.getElementById(`campRestingText-${data.campaignId}`);
    const badge = document.getElementById(`campStatusBadge-${data.campaignId}`);

    if (box && text) {
        box.style.display = 'block';
        text.textContent = `فترة راحة أمان لحماية الرقم: متبقي ${timeFormatted} دقيقة...`;
    }
    if (badge) {
        badge.className = 'status-badge resting';
        badge.textContent = 'في استراحة أمان';
    }

    if (currentActiveCampaign && currentActiveCampaign.id === Number(data.campaignId)) {
        currentActiveCampaign.status = 'resting';
        const banner = document.getElementById('activeCampaignBanner');
        const statusTag = document.getElementById('bannerStatusTag');
        const statusText = document.getElementById('bannerStatusText');
        if (banner) banner.classList.add('resting');
        if (statusTag) statusTag.classList.add('resting');
        if (statusText) statusText.textContent = `في فترة استراحة أمان (متبقي ${timeFormatted})`;
    }
}

async function checkActiveCampaign() {
    try {
        const res = await fetch('/api/campaigns/active');
        const data = await res.json();
        if (data.success && data.activeCampaign) {
            currentActiveCampaign = data.activeCampaign;
            renderActiveCampaignBanner(currentActiveCampaign);
        } else {
            hideActiveCampaignBanner();
        }
    } catch (e) {
        console.error('Error checking active campaign:', e);
    }
}

function renderActiveCampaignBanner(camp) {
    if (!camp) return hideActiveCampaignBanner();
    currentActiveCampaign = camp;

    const banner = document.getElementById('activeCampaignBanner');
    if (!banner) return;

    banner.style.display = 'block';

    const titleEl = document.getElementById('bannerCampaignTitle');
    const accEl = document.getElementById('bannerAccountName');
    const currentProgressEl = document.getElementById('bannerCurrentProgress');
    const totalTargetsEl = document.getElementById('bannerTotalTargets');
    const restingWrapper = document.getElementById('bannerRestingCountdownWrapper');
    const statusTag = document.getElementById('bannerStatusTag');
    const statusText = document.getElementById('bannerStatusText');
    const pauseBtn = document.getElementById('btnBannerPauseResume');
    const progressFill = document.getElementById('bannerProgressBarFill');
    const percentEl = document.getElementById('bannerProgressPercent');
    const subInfoEl = document.getElementById('bannerProgressSubInfo');
    const sentCountEl = document.getElementById('bannerSentCount');
    const failedCountEl = document.getElementById('bannerFailedCount');

    const total = camp.total_targets || 0;
    const sent = camp.sent_count || 0;
    const failed = camp.failed_count || 0;
    const current = Math.min(sent + failed, total);
    const percent = total > 0 ? Math.round((current / total) * 100) : 0;

    if (titleEl) titleEl.textContent = camp.title || 'حملة إرسال نشطة';
    if (accEl) accEl.textContent = camp.account_name || 'الرقم الرئيسي';
    if (currentProgressEl) currentProgressEl.textContent = current;
    if (totalTargetsEl) totalTargetsEl.textContent = total;
    if (progressFill) progressFill.style.width = `${percent}%`;
    if (percentEl) percentEl.textContent = `${percent}%`;
    if (sentCountEl) sentCountEl.textContent = sent;
    if (failedCountEl) failedCountEl.textContent = failed;

    banner.classList.remove('resting', 'paused');
    if (statusTag) statusTag.classList.remove('resting', 'paused');

    if (camp.status === 'paused') {
        banner.classList.add('paused');
        if (statusTag) statusTag.classList.add('paused');
        if (statusText) statusText.textContent = 'الحملة متوقفة مؤقتاً';
        if (pauseBtn) {
            pauseBtn.className = 'btn btn-primary';
            pauseBtn.innerHTML = '<i class="fa-solid fa-play"></i> <span id="btnBannerPauseResumeText">استئناف الإرسال</span>';
        }
        if (subInfoEl) subInfoEl.textContent = 'تم إيقاف الإرسال مؤقتاً، اضغط استئناف للمتابعة';
        if (restingWrapper) restingWrapper.style.display = 'none';
    } else if (camp.status === 'resting') {
        banner.classList.add('resting');
        if (statusTag) statusTag.classList.add('resting');
        if (statusText) statusText.textContent = 'في فترة استراحة أمان';
        if (pauseBtn) {
            pauseBtn.className = 'btn btn-warning';
            pauseBtn.innerHTML = '<i class="fa-solid fa-pause"></i> <span id="btnBannerPauseResumeText">إيقاف مؤقت</span>';
        }
        if (restingWrapper) restingWrapper.style.display = 'inline-flex';
        if (subInfoEl) subInfoEl.textContent = 'تبريد الرقم لحمايته من حظر واتساب';
    } else {
        // running
        if (statusText) statusText.textContent = 'جاري الإرسال المباشر لايف';
        if (pauseBtn) {
            pauseBtn.className = 'btn btn-warning';
            pauseBtn.innerHTML = '<i class="fa-solid fa-pause"></i> <span id="btnBannerPauseResumeText">إيقاف مؤقت</span>';
        }
        if (subInfoEl) subInfoEl.textContent = 'جاري الإرسال وفق إعدادات الحملة';
        if (restingWrapper) restingWrapper.style.display = 'none';
    }
}

function hideActiveCampaignBanner() {
    const banner = document.getElementById('activeCampaignBanner');
    if (banner) banner.style.display = 'none';
    currentActiveCampaign = null;
}

async function toggleActiveCampaignPause() {
    if (!currentActiveCampaign) return;
    const id = currentActiveCampaign.id;
    if (currentActiveCampaign.status === 'paused') {
        await resumeCampaign(id);
    } else {
        await pauseCampaign(id);
    }
}

async function cancelActiveCampaignDirect() {
    if (!currentActiveCampaign) return;
    const id = currentActiveCampaign.id;
    if (!confirm('هل أنت متأكد من إلغاء هذه الحملة وإيقاف إرسال الرسائل فوراً؟')) return;

    try {
        hideActiveCampaignBanner();
        showAlert('جاري إلغاء الحملة وإيقاف الإرسال فوراً...', 'info');

        const res = await fetch(`/api/campaigns/${id}/cancel`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم إلغاء الحملة وإيقاف الإرسال فوراً بنجاح!', 'success');
        }
        checkActiveCampaign();
        loadCampaigns();
        loadAnalytics();
    } catch (e) {
        showAlert('خطأ أثناء إلغاء الحملة: ' + e.message, 'error');
    }
}

function appendTwoWayChatCTA() {
    const textarea = document.getElementById('campSingleMsg');
    if (!textarea) return;
    const cta = '\n\n📌 لتصلك أسعار وعروض اليوم بانتظام، يرجى حفظ رقمنا والرد علينا بكلمة (تم) 👍';
    if (!textarea.value.includes('رد علينا بكلمة (تم)')) {
        textarea.value = (textarea.value.trim() + cta).trim();
    }
    textarea.focus();
}

function appendSaveContactCTA() {
    const textarea = document.getElementById('campSingleMsg');
    if (!textarea) return;
    const cta = '\n\n📌 يرجى حفظ رقمنا في جهات اتصالك لتفعيل استلام الأسعار اليومية وتفادي ضياع العروض 📞';
    if (!textarea.value.includes('يرجى حفظ رقمنا')) {
        textarea.value = (textarea.value.trim() + cta).trim();
    }
    textarea.focus();
}

async function previewPolymorphicVariations() {
    const textarea = document.getElementById('campSingleMsg');
    const previewArea = document.getElementById('polymorphicPreviewArea');
    const samplesGrid = document.getElementById('polymorphicSamplesGrid');

    let text = textarea ? textarea.value.trim() : '';
    if (!text) {
        text = 'أسعار اليوم من دواجن أبو الدهب:\n- فراخ بيضا: 68 ج\n- بانيه: 165 ج\nالتوصيل فوري لجميع الأماكن.\nللتواصل والطلب كلمنا على الواتساب.';
        if (textarea) textarea.value = text;
    }

    if (!previewArea || !samplesGrid) return;
    previewArea.style.display = 'block';
    samplesGrid.innerHTML = '<div style="grid-column: 1 / -1; text-align:center; padding:15px; color:var(--color-muted);"><i class="fa-solid fa-spinner fa-spin"></i> جاري تجهيز معاينات الرسالة...</div>';

    try {
        const res = await fetch('/api/campaigns/preview-polymorphic', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: text })
        });
        const data = await res.json();
        if (data.success && Array.isArray(data.samples)) {
            let html = '';
            const labels = ['العميل الأول (صيغة 1)', 'العميل الثاني (صيغة 2)', 'العميل الثالث (صيغة 3)'];
            const colors = ['#1f6b47', '#4d7f68', '#8a5a22'];

            data.samples.forEach((sample, idx) => {
                html += `
                    <div style="background:var(--color-paper-0); border:1px solid var(--color-rule); border-radius:8px; padding:10px; display:flex; flex-direction:column; justify-content:space-between;">
                        <div>
                            <div style="font-size:0.75rem; font-weight:700; color:${colors[idx]}; margin-bottom:6px; display:flex; align-items:center; gap:4px;">
                                <i class="fa-solid fa-user-check"></i> ${labels[idx]}
                            </div>
                            <pre style="white-space:pre-wrap; word-break:break-word; font-family:inherit; font-size:0.77rem; color:var(--color-ink); line-height:1.45; background:var(--color-paper-3); padding:8px; border-radius:6px; margin:0;">${escapeHtml(sample)}</pre>
                        </div>
                        <div style="font-size:0.7rem; color:var(--color-muted); margin-top:6px; border-top:1px solid var(--color-rule); padding-top:4px;">
                            <i class="fa-solid fa-circle-check text-emerald"></i> تمت معالجة بدائل Spintax والمتغيرات
                        </div>
                    </div>
                `;
            });
            samplesGrid.innerHTML = html;
        } else {
            samplesGrid.innerHTML = `<div style="grid-column: 1 / -1; color:var(--color-error); padding:10px;">${data.error || 'فشل التوليد'}</div>`;
        }
    } catch (e) {
        samplesGrid.innerHTML = `<div style="grid-column: 1 / -1; color:var(--color-error); padding:10px;">خطأ: ${e.message}</div>`;
    }
}

async function handleCampAccountSelectChange() {
    const select = document.getElementById('campAccountSelect');
    const badge = document.getElementById('campAccountDailyQuotaBadge');
    if (!select || !badge) return;

    const accId = Number(select.value || activeAccountId || 1);
    try {
        const res = await fetch(`/api/accounts/${accId}/daily-stats`);
        const data = await res.json();
        if (data.success && data.stats) {
            const { sentToday, recommendedDailyCap, remainingSafe, isCapExceeded, isNearCap } = data.stats;
            let color = '#1f6b47';
            let icon = 'fa-circle-check';
            let warningText = '';

            if (isCapExceeded) {
                color = '#a33636';
                icon = 'fa-triangle-exclamation';
                warningText = ' (⚠️ تم بلوغ السقف الآمن لليوم!)';
            } else if (isNearCap) {
                color = '#96620f';
                icon = 'fa-circle-exclamation';
                warningText = ' (قاربت على سقف الأمان اليومي)';
            }

            badge.innerHTML = `
                <span style="color:${color}; font-weight:700;">
                    <i class="fa-solid ${icon}"></i> المرسل اليوم: ${sentToday} / ${recommendedDailyCap} رسالة
                </span>
                <span class="text-muted">• المتبقي الآمن اليوم: <strong>${remainingSafe}</strong> رسالة${warningText}</span>
            `;
        }
    } catch (e) {
        badge.innerHTML = '<span class="text-muted"><i class="fa-solid fa-shield-halved text-emerald"></i> مبدأ السلامة مفعل</span>';
    }

    updateCampTargetPreview();
}

function applySafetyProfileByAudience() {
    const targetType = document.getElementById('campTargetType')?.value || 'saved_only';
    const banner = document.getElementById('campSafetyProfileBanner');
    const minDelay = document.getElementById('campMinDelay');
    const maxDelay = document.getElementById('campMaxDelay');
    const batchSize = document.getElementById('campBatchSize');
    const restMinutes = document.getElementById('campRestMinutes');
    const limitTypeEl = document.getElementById('campLimitType');
    const limitValEl = document.getElementById('campLimitValue');

    if (targetType === 'saved_only') {
        // Low-risk profile: Audience has user's contact saved
        if (minDelay) minDelay.value = 10;
        if (maxDelay) maxDelay.value = 18;
        if (batchSize) batchSize.value = 20;
        if (restMinutes) restMinutes.value = 5;

        if (banner) {
            banner.style.background = 'var(--tint-success-soft)';
            banner.style.color = '#1f6b47';
            banner.innerHTML = '<i class="fa-solid fa-shield-check"></i> <span><strong>وضع أمان منخفض المخاطر:</strong> جمهور مسجل بالاسم بالهاتف.</span>';
        }
    } else {
        // High-risk profile: Unsaved or unknown contacts -> Maximum Safety Principle
        if (minDelay) minDelay.value = 15;
        if (maxDelay) maxDelay.value = 25;
        if (batchSize) batchSize.value = 15;
        if (restMinutes) restMinutes.value = 10;

        // Auto-suggest safe count limit for unsaved audience to prevent bans
        if (limitTypeEl && limitTypeEl.value === 'all') {
            limitTypeEl.value = 'count';
            if (limitValEl) limitValEl.value = 70;
            handleCampLimitTypeChange();
        }

        if (banner) {
            banner.style.background = 'var(--tint-accent2-soft)';
            banner.style.color = '#96620f';
            banner.innerHTML = '<i class="fa-solid fa-shield-halved"></i> <span><strong>وضع الأمان المشدد تلقائياً:</strong> أرقام غير مسجلة - فواصل (15-25 ثانية) وسقف 70 عميل لحماية الخط.</span>';
        }
    }
}

function checkCampaignTimingSafety() {
    const scheduledVal = document.getElementById('campScheduledAt')?.value;
    const warningBox = document.getElementById('campOffHoursWarning');
    const warningText = document.getElementById('campOffHoursWarningText');
    if (!warningBox) return;

    const targetDate = scheduledVal ? new Date(scheduledVal) : new Date();
    const hours = targetDate.getHours();
    const minutes = targetDate.getMinutes();

    // Dangerous hours: late night (after 21:30) or early morning (before 09:30)
    const isLateNight = hours >= 22 || (hours === 21 && minutes >= 30);
    const isEarlyMorning = hours < 9 || (hours === 9 && minutes < 30);

    if (isLateNight || isEarlyMorning) {
        warningBox.style.display = 'block';
        if (warningText) {
            warningText.innerHTML = `<strong>⚠️ تنبيه توقيت السلامة:</strong> الوقت المحدد (${targetDate.toLocaleTimeString('ar-EG', {hour:'2-digit', minute:'2-digit'})}) خارج أوقات الاستجابة اليومية (10:00 ص - 8:30 م). الإرسال في هذا التوقيت يرفع نسبة قيام الزبائن بحظر الرقم إلى 80%! يُفضل جدولتها للصباح.`;
        }
    } else {
        warningBox.style.display = 'none';
    }
}

function showCreateCampaignModal() {
    document.getElementById('campTitle').value = '';
    document.getElementById('campTargetType').value = 'saved_only';
    toggleCampaignTargetUI();
    document.getElementById('campSingleMsg').value = '';

    const campSelect = document.getElementById('campAccountSelect');
    if (campSelect) {
        campSelect.value = activeAccountId || 1;
    }

    const excludeEl = document.getElementById('campExcludeMessaged');
    if (excludeEl) excludeEl.checked = false;

    const limitTypeEl = document.getElementById('campLimitType');
    if (limitTypeEl) limitTypeEl.value = 'all';

    const limitValEl = document.getElementById('campLimitValue');
    if (limitValEl) limitValEl.value = '70';

    handleCampLimitTypeChange();
    applySafetyProfileByAudience();
    handleCampAccountSelectChange();
    checkCampaignTimingSafety();
    updateCampTargetPreview();

    document.getElementById('campScheduledAt').value = '';
    removeUploadedMedia('campMediaInput', 'campMediaPreview', 'campMediaPath', 'campMediaPlaceholder');
    openModal('campaignModal');
}

function startBroadcastToCurrentAccount() {
    showCreateCampaignModal();
    const campAccSelect = document.getElementById('campAccountSelect');
    if (campAccSelect) {
        campAccSelect.value = activeAccountId || 1;
    }

    const campTargetType = document.getElementById('campTargetType');
    if (campTargetType) {
        campTargetType.value = 'saved_only';
        toggleCampaignTargetUI();
    }
    const titleInput = document.getElementById('campTitle');
    const selectedAcc = accountsList.find(a => a.id === Number(activeAccountId || 1));
    if (titleInput && selectedAcc) {
        titleInput.value = `حملة شاملة لعملاء ${selectedAcc.name}`;
    } else if (titleInput) {
        titleInput.value = `حملة جديدة`;
    }

    handleCampAccountSelectChange();
    applySafetyProfileByAudience();
    updateCampTargetPreview();
}

function handleCampLimitTypeChange() {
    const limitType = document.getElementById('campLimitType')?.value || 'all';
    const wrapper = document.getElementById('campLimitValueWrapper');
    const label = document.getElementById('campLimitValueLabel');
    const suffix = document.getElementById('campLimitSuffix');
    const input = document.getElementById('campLimitValue');

    if (!wrapper || !input) return;

    if (limitType === 'all') {
        wrapper.style.display = 'none';
    } else if (limitType === 'count') {
        wrapper.style.display = 'block';
        if (label) label.textContent = 'العدد المحدد من العملاء:';
        if (suffix) suffix.textContent = 'عميل';
        input.min = '1';
        input.removeAttribute('max');
        if (!input.value || Number(input.value) <= 0 || Number(input.value) > 10000) input.value = '100';
    } else if (limitType === 'percent') {
        wrapper.style.display = 'block';
        if (label) label.textContent = 'النسبة المئوية من الجمهور:';
        if (suffix) suffix.textContent = '%';
        input.min = '1';
        input.max = '100';
        if (!input.value || Number(input.value) <= 0 || Number(input.value) > 100) input.value = '25';
    }

    updateCampTargetPreview();
}

let campPreviewDebounceTimer = null;
function updateCampTargetPreview() {
    clearTimeout(campPreviewDebounceTimer);
    campPreviewDebounceTimer = setTimeout(async () => {
        const rawAccountVal = document.getElementById('campAccountSelect')?.value;
        const account_id = Number(rawAccountVal || activeAccountId || 1);
        const target_type = document.getElementById('campTargetType')?.value || 'all';
        const target_tag = target_type === 'tag' ? document.getElementById('campTargetTag')?.value : null;
        const exclude_already_messaged = document.getElementById('campExcludeMessaged')?.checked ? 1 : 0;
        const limit_type = document.getElementById('campLimitType')?.value || 'all';
        const limit_value = parseInt(document.getElementById('campLimitValue')?.value) || 0;

        let target_contact_ids = null;
        if (selectedContactIds.size > 0 && target_type === 'selected') {
            target_contact_ids = Array.from(selectedContactIds);
        }

        try {
            const res = await fetch('/api/campaigns/preview-targets', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    account_id,
                    target_type,
                    target_tag,
                    target_contact_ids,
                    exclude_already_messaged,
                    limit_type,
                    limit_value
                })
            });
            const data = await res.json();
            if (data.success) {
                const finalEl = document.getElementById('campTargetFinalCount');
                const breakdownEl = document.getElementById('campTargetBreakdownText');

                if (finalEl) finalEl.textContent = Number(data.finalTargetCount || 0).toLocaleString();

                if (breakdownEl) {
                    if (exclude_already_messaged) {
                        breakdownEl.innerHTML = `(الكل: <strong>${data.totalBase}</strong> | تم استبعاد <strong>${data.alreadyMessagedCount}</strong> سبق مراسلتهم | المتاح الجديد: <strong>${data.newContactsCount}</strong>)`;
                    } else {
                        breakdownEl.innerHTML = `(الجمهور المتاح: <strong>${data.totalBase}</strong> | منهم <strong>${data.alreadyMessagedCount}</strong> سبق مراسلتهم مسبقاً)`;
                    }
                }
            }
        } catch (e) {
            console.error('Error previewing targets:', e);
        }
    }, 150);
}

function handleCampAccountChange(accVal) {
    // Rotation removed - account is strictly isolated
}

function toggleCampaignTargetUI() {
    const type = document.getElementById('campTargetType').value;
    const tagWrapper = document.getElementById('campTagSelectWrapper');
    tagWrapper.style.display = type === 'tag' ? 'block' : 'none';
}

function toggleCampMsgTypeUI() {
    const selected = document.querySelector('input[name="campMsgType"]:checked').value;
    const seqWrapper = document.getElementById('campSequenceWrapper');
    const singleWrapper = document.getElementById('campSingleMsgWrapper');

    if (selected === 'sequence') {
        seqWrapper.style.display = 'block';
        singleWrapper.style.display = 'none';
    } else {
        seqWrapper.style.display = 'none';
        singleWrapper.style.display = 'block';
    }
}

async function handleCreateCampaign(e) {
    e.preventDefault();
    const rawAccountVal = document.getElementById('campAccountSelect').value;
    const account_id = Number(rawAccountVal || activeAccountId || 1);
    const is_rotation = 0;
    const rotation_accounts = '';

    const title = document.getElementById('campTitle').value.trim();
    const target_type = document.getElementById('campTargetType').value;
    const target_tag = target_type === 'tag' ? document.getElementById('campTargetTag').value : null;

    const exclude_already_messaged = document.getElementById('campExcludeMessaged')?.checked ? 1 : 0;
    const limit_type = document.getElementById('campLimitType')?.value || 'all';
    const limit_value = parseInt(document.getElementById('campLimitValue')?.value) || 0;

    const msgType = document.querySelector('input[name="campMsgType"]:checked').value;
    const sequence_id = msgType === 'sequence' ? document.getElementById('campSequenceSelect').value : null;
    const single_message = msgType === 'single' ? document.getElementById('campSingleMsg').value.trim() : null;
    const media_path = document.getElementById('campMediaPath') ? document.getElementById('campMediaPath').value : null;

    const scheduled_at = document.getElementById('campScheduledAt').value;
    const min_delay_sec = document.getElementById('campMinDelay').value;
    const max_delay_sec = document.getElementById('campMaxDelay').value;
    const batch_size = document.getElementById('campBatchSize').value;
    const rest_minutes = document.getElementById('campRestMinutes').value;
    const auto_spin = document.getElementById('campAutoSpin').checked ? 1 : 0;

    let target_contact_ids = null;
    if (selectedContactIds.size > 0 && target_type === 'selected') {
        target_contact_ids = Array.from(selectedContactIds);
    }

    try {
        const res = await fetch('/api/campaigns', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                account_id,
                is_rotation,
                rotation_accounts,
                title,
                target_type,
                target_tag,
                target_contact_ids,
                exclude_already_messaged,
                limit_type,
                limit_value,
                sequence_id,
                single_message,
                media_path,
                scheduled_at: scheduled_at ? new Date(scheduled_at).toISOString() : new Date().toISOString(),
                min_delay_sec,
                max_delay_sec,
                batch_size,
                rest_minutes,
                auto_spin
            })
        });
        const data = await res.json();
        if (data.success) {
            showAlert(`تم بنجاح جدولة الحملة واستهداف ${data.totalTargets} جهة!`, 'success');
            removeUploadedMedia('campMediaInput', 'campMediaPreview', 'campMediaPath', 'campMediaPlaceholder');
            closeModal('campaignModal');
            checkActiveCampaign();
            loadCampaigns();
            loadAnalytics();
        } else {
            showAlert(data.error || 'حدث خطأ', 'error');
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    }
}

async function pauseCampaign(id) {
    try {
        await fetch(`/api/campaigns/${id}/pause`, { method: 'POST' });
        checkActiveCampaign();
        loadCampaigns();
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function resumeCampaign(id) {
    try {
        await fetch(`/api/campaigns/${id}/resume`, { method: 'POST' });
        checkActiveCampaign();
        loadCampaigns();
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function cancelCampaign(id) {
    if (!confirm('هل أنت متأكد من إلغاء هذه الحملة نهائياً وإيقاف الإرسال فوراً؟')) return;
    try {
        if (currentActiveCampaign && currentActiveCampaign.id === Number(id)) {
            hideActiveCampaignBanner();
        }
        await fetch(`/api/campaigns/${id}/cancel`, { method: 'POST' });
        showAlert('تم إلغاء الحملة وتوقف الإرسال فوراً وبنجاح!', 'success');
        checkActiveCampaign();
        loadCampaigns();
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function deleteCampaignPrompt(id) {
    if (!confirm('هل أنت متأكد من رغبتك في حذف هذه الحملة وسجلاتها نهائياً من النظام؟')) return;
    try {
        if (currentActiveCampaign && currentActiveCampaign.id === Number(id)) {
            hideActiveCampaignBanner();
        }
        const res = await fetch(`/api/campaigns/${id}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم حذف الحملة بنجاح!', 'success');
            checkActiveCampaign();
            loadCampaigns();
            loadAnalytics();
            loadLogs();
        } else {
            showAlert(data.error || 'فشل حذف الحملة', 'error');
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function deleteAllCampaignsPrompt() {
    if (!confirm('تحذير: هل أنت متأكد من حذف كافة الحملات السابقة وسجلاتها لهذا الرقم؟')) return;
    try {
        hideActiveCampaignBanner();
        const res = await fetch(`/api/campaigns?accountId=${activeAccountId || 1}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم حذف كافة الحملات السابقة بنجاح!', 'success');
            checkActiveCampaign();
            loadCampaigns();
            loadAnalytics();
            loadLogs();
        } else {
            showAlert(data.error || 'فشل حذف الحملات', 'error');
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

async function runCampaignNow(id) {
    try {
        await fetch(`/api/campaigns/${id}/run-now`, { method: 'POST' });
        showAlert('بدأ إطلاق الحملة الآن!', 'success');
        checkActiveCampaign();
        loadCampaigns();
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
    }
}

// ================= LOGS =================

async function loadLogs() {
    try {
        const query = `&accountId=${activeAccountId || 1}`;
        const res = await fetch(`/api/logs?limit=50${query}`);
        const data = await res.json();
        if (data.success) {
            renderLogsTable(data.logs);
        }
    } catch (e) {
        console.error('Error loading logs:', e);
    }
}

function renderLogsTable(logs) {
    const tbody = document.getElementById('logsTableBody');
    if (!tbody) return;

    if (logs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center p-4 text-muted">لا توجد رسائل مسجلة في السجل بعد.</td></tr>';
        return;
    }

    let html = '';
    logs.forEach(l => {
        const isSent = l.status === 'sent';
        html += `
            <tr>
                <td><span style="font-size:0.8rem; background:var(--color-paper-3); padding:2px 8px; border-radius:4px;">${escapeHtml(l.account_name || 'الرئيسي')}</span></td>
                <td><strong>${escapeHtml(l.campaign_title || 'إرسال مباشر')}</strong></td>
                <td>${escapeHtml(l.contact_name || 'بدون اسم')}</td>
                <td dir="ltr" style="text-align:right;">${escapeHtml(l.phone)}</td>
                <td style="max-width:240px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                    ${l.media_path ? '<span class="media-badge-tag"><i class="fa-solid fa-image"></i> صورة</span>' : ''}
                    ${escapeHtml(l.message_content)}
                </td>
                <td>
                    <span class="status-badge ${isSent ? 'completed' : 'cancelled'}">
                        ${isSent ? 'تم الإرسال بنجاح' : 'فشل: ' + (l.error_message || 'خطأ')}
                    </span>
                </td>
                <td class="text-muted" style="font-size:0.8rem;">
                    ${l.sent_at ? new Date(l.sent_at).toLocaleTimeString('ar-EG') : '-'}
                </td>
            </tr>
        `;
    });
    tbody.innerHTML = html;
}

function appendLiveLog(data) {
    const tbody = document.getElementById('logsTableBody');
    if (!tbody) return;

    const tr = document.createElement('tr');
    tr.style.backgroundColor = 'var(--tint-success-soft)';
    const isSent = data.status === 'sent';

    tr.innerHTML = `
        <td><span style="font-size:0.8rem; background:var(--color-paper-3); padding:2px 8px; border-radius:4px;">رقم #${data.accountId || 1}</span></td>
        <td><strong>حملة جارية</strong></td>
        <td>${escapeHtml(data.contactName || 'بدون اسم')}</td>
        <td dir="ltr" style="text-align:right;">${escapeHtml(data.phone)}</td>
        <td class="text-muted">رسالة حملة مخصصة</td>
        <td>
            <span class="status-badge ${isSent ? 'completed' : 'cancelled'}">
                ${isSent ? 'تم الإرسال بنجاح' : 'فشل'}
            </span>
        </td>
        <td class="text-muted" style="font-size:0.8rem;">${data.time || new Date().toLocaleTimeString('ar-EG')}</td>
    `;

    tbody.insertBefore(tr, tbody.firstChild);
}

// ================= QUICK TEST SEND & RECIPIENT AUTOCOMPLETE =================

let recipientSearchTimer = null;

function onQuickAccountChange() {
    clearSelectedRecipient();
}

function handleRecipientSearch(query) {
    if (recipientSearchTimer) clearTimeout(recipientSearchTimer);

    const targetHidden = document.getElementById('quickRecipientTarget');
    // If already locked to an item and user hasn't cleared, don't reopen
    if (targetHidden && targetHidden.value && document.getElementById('quickRecipientSearchInput').readOnly) {
        return;
    }

    const accountSelect = document.getElementById('quickAccountSelect');
    const accountId = accountSelect ? accountSelect.value : (activeAccountId || 1);

    recipientSearchTimer = setTimeout(async () => {
        try {
            const trimmed = (query || '').trim();
            const res = await fetch(`/api/recipients/autocomplete?accountId=${encodeURIComponent(accountId)}&q=${encodeURIComponent(trimmed)}`);
            const data = await res.json();
            if (data.success) {
                renderRecipientDropdown(data.results, trimmed);
            }
        } catch (err) {
            console.error('Autocomplete fetch error:', err);
        }
    }, 180);
}

function renderRecipientDropdown(items, query) {
    const dropdown = document.getElementById('recipientSuggestionsDropdown');
    if (!dropdown) return;

    if (!items || items.length === 0) {
        if (query && query.length >= 3) {
            dropdown.innerHTML = `
                <div class="autocomplete-item" onclick="selectDirectTypedRecipient('${escapeForJs(query)}')">
                    <div class="autocomplete-item-main">
                        <div class="autocomplete-item-icon user">
                            <i class="fa-solid fa-paper-plane"></i>
                        </div>
                        <div class="autocomplete-item-texts">
                            <strong>إرسال مباشر إلى الرقم: ${escapeHtml(query)}</strong>
                            <span>رقم جديد غير مسجل</span>
                        </div>
                    </div>
                    <span class="target-badge custom">إرسال لرقم جديد</span>
                </div>
            `;
            dropdown.style.display = 'block';
        } else {
            dropdown.innerHTML = '<div class="autocomplete-dropdown-empty">لا توجد جهات اتصال أو مجموعات مطابقة</div>';
            dropdown.style.display = 'block';
        }
        return;
    }

    let html = '';
    // Offer direct typed option if user entered numbers
    if (query && /^\+?[0-9]{5,20}$/.test(query.replace(/[\s\-]/g, ''))) {
        html += `
            <div class="autocomplete-item" onclick="selectDirectTypedRecipient('${escapeForJs(query)}')">
                <div class="autocomplete-item-main">
                    <div class="autocomplete-item-icon user">
                        <i class="fa-solid fa-paper-plane"></i>
                    </div>
                    <div class="autocomplete-item-texts">
                        <strong>إرسال مباشر للرقم المكتوب: ${escapeHtml(query)}</strong>
                        <span>رقم يدوي</span>
                    </div>
                </div>
                <span class="target-badge custom">مباشر</span>
            </div>
        `;
    }

    items.forEach(item => {
        const isGroup = item.is_group === 1;
        const iconClass = isGroup ? 'group' : 'user';
        const icon = isGroup ? 'fa-users' : 'fa-user';
        const badgeClass = isGroup ? 'group' : 'individual';
        const badgeText = isGroup ? `مجموعة (${item.group_members_count || 0} عضو)` : (item.tag || 'فرد');
        const displaySub = item.phone || item.jid || '';

        const itemJson = JSON.stringify(item).replace(/"/g, '&quot;');

        html += `
            <div class="autocomplete-item" onclick='selectAutocompleteRecipient(${itemJson})'>
                <div class="autocomplete-item-main">
                    <div class="autocomplete-item-icon ${iconClass}">
                        <i class="fa-solid ${icon}"></i>
                    </div>
                    <div class="autocomplete-item-texts">
                        <strong>${escapeHtml(item.name || (isGroup ? 'مجموعة واتساب' : 'بدون اسم'))}</strong>
                        <span>${escapeHtml(displaySub)}</span>
                    </div>
                </div>
                <div class="autocomplete-item-meta">
                    <span class="target-badge ${badgeClass}">${escapeHtml(badgeText)}</span>
                </div>
            </div>
        `;
    });

    dropdown.innerHTML = html;
    dropdown.style.display = 'block';
}

function selectAutocompleteRecipient(item) {
    const searchInput = document.getElementById('quickRecipientSearchInput');
    const targetHidden = document.getElementById('quickRecipientTarget');
    const dropdown = document.getElementById('recipientSuggestionsDropdown');
    const preview = document.getElementById('selectedRecipientPreview');
    const badge = document.getElementById('targetCardTypeBadge');
    const nameEl = document.getElementById('targetCardName');
    const phoneEl = document.getElementById('targetCardPhone');
    const btnClear = document.getElementById('btnClearTarget');
    const accountSelect = document.getElementById('quickAccountSelect');

    const targetVal = item.phone || item.jid;
    targetHidden.value = targetVal;
    searchInput.value = item.name || targetVal;
    searchInput.readOnly = true;

    if (preview) {
        const isGroup = item.is_group === 1;
        const selectedAcc = accountsList.find(a => a.id === Number(accountSelect?.value));
        const senderName = selectedAcc ? selectedAcc.name : 'الرقم المختار';
        badge.className = `target-badge ${isGroup ? 'group' : 'individual'}`;
        badge.textContent = isGroup ? `مجموعة (${item.group_members_count || 0} عضو)` : (item.tag || 'فرد');
        nameEl.innerHTML = `${escapeHtml(item.name || (isGroup ? 'مجموعة واتساب' : 'جهة اتصال'))} <small style="color:var(--primary); font-weight:normal;">[إرسال عبر: ${escapeHtml(senderName)}]</small>`;
        phoneEl.textContent = targetVal;
        preview.style.display = 'flex';
    }

    if (btnClear) btnClear.style.display = 'inline-block';
    if (dropdown) dropdown.style.display = 'none';
}

function selectDirectTypedRecipient(typed) {
    selectAutocompleteRecipient({
        name: typed,
        phone: typed,
        jid: typed,
        is_group: typed.includes('@g.us') ? 1 : 0,
        tag: 'رقم مخصص'
    });
}

function clearSelectedRecipient() {
    const searchInput = document.getElementById('quickRecipientSearchInput');
    const targetHidden = document.getElementById('quickRecipientTarget');
    const dropdown = document.getElementById('recipientSuggestionsDropdown');
    const preview = document.getElementById('selectedRecipientPreview');
    const btnClear = document.getElementById('btnClearTarget');

    if (searchInput) {
        searchInput.value = '';
        searchInput.readOnly = false;
        searchInput.focus();
    }
    if (targetHidden) targetHidden.value = '';
    if (preview) preview.style.display = 'none';
    if (btnClear) btnClear.style.display = 'none';
    if (dropdown) dropdown.style.display = 'none';
}

// Close autocomplete dropdown on outside click
document.addEventListener('click', (e) => {
    const dropdown = document.getElementById('recipientSuggestionsDropdown');
    const wrapper = document.querySelector('.autocomplete-combobox-wrapper');
    if (dropdown && wrapper && !wrapper.contains(e.target)) {
        dropdown.style.display = 'none';
    }
});

async function handleQuickSend(e) {
    e.preventDefault();
    const account_id = document.getElementById('quickAccountSelect').value;
    const targetHidden = document.getElementById('quickRecipientTarget');
    const searchInput = document.getElementById('quickRecipientSearchInput');
    const msgInput = document.getElementById('quickMessage');
    const mediaHidden = document.getElementById('quickMediaPath');
    const btn = document.getElementById('quickSendBtn');

    const phone = (targetHidden.value || searchInput.value || '').trim();
    const message = msgInput.value.trim();
    const media_path = mediaHidden ? mediaHidden.value : null;

    if (!phone) {
        showAlert('يرجى اختيار جهة اتصال أو مجموعة أو كتابة رقم هاتف صالح', 'warning');
        return;
    }

    if (!message && !media_path) {
        showAlert('يرجى كتابة نص الرسالة أو إرفاق صورة العرض أولاً', 'warning');
        return;
    }

    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جاري الإرسال ومحاكاة الكتابة...';

    try {
        const res = await fetch('/api/send-direct', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account_id, phone, message, media_path })
        });
        const data = await res.json();
        if (data.success) {
            const selectedAcc = accountsList.find(a => a.id === Number(account_id));
            showAlert(`تم إرسال الرسالة بنجاح عبر حساب "${selectedAcc?.name || '#' + account_id}"!`, 'success');
            msgInput.value = '';
            removeUploadedMedia('quickMediaInput', 'quickMediaPreview', 'quickMediaPath', 'quickMediaPlaceholder');
            clearSelectedRecipient();
            loadLogs();
            loadAnalytics();
        } else {
            showAlert(data.error || 'فشل إرسال الرسالة', 'error');
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> إرسال الآن';
    }
}

// ================= MEDIA UPLOAD HELPERS =================
async function handleMediaSelected(inputEl, previewId, hiddenInputId, placeholderId, imgId, nameId) {
    if (!inputEl.files || !inputEl.files[0]) return;
    const file = inputEl.files[0];
    const previewEl = document.getElementById(previewId);
    const hiddenEl = document.getElementById(hiddenInputId);
    const placeholderEl = document.getElementById(placeholderId);
    const imgEl = document.getElementById(imgId);
    const nameEl = document.getElementById(nameId);

    if (file.size > 30 * 1024 * 1024) {
        showAlert('حجم الملف كبير جداً. الحد الأقصى 30 ميجابايت', 'warning');
        inputEl.value = '';
        return;
    }

    const formData = new FormData();
    formData.append('media', file);

    try {
        if (placeholderEl) {
            placeholderEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin" style="font-size:1.6rem; color:var(--cyan); margin-bottom:6px;"></i><div style="font-size:0.85rem; color:var(--text-main);">جاري رفع الملف إلى الخادم...</div>';
        }

        const res = await fetch('/api/upload', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();
        if (data.success) {
            hiddenEl.value = data.filePath;
            if (imgEl) imgEl.src = data.url;
            if (nameEl) nameEl.textContent = file.name;
            if (previewEl) previewEl.style.display = 'flex';
            if (placeholderEl) placeholderEl.style.display = 'none';
            showAlert('تم رفع بنر/صورة العرض بنجاح! ستُرسل للمستلم مع النص (Caption).', 'success');
        } else {
            showAlert(data.error || 'فشل رفع الملف', 'error');
            removeUploadedMedia(inputEl.id, previewId, hiddenInputId, placeholderId);
        }
    } catch (err) {
        showAlert('خطأ أثناء رفع الملف: ' + err.message, 'error');
        removeUploadedMedia(inputEl.id, previewId, hiddenInputId, placeholderId);
    }
}

function removeUploadedMedia(inputId, previewId, hiddenInputId, placeholderId) {
    const inputEl = document.getElementById(inputId);
    const previewEl = document.getElementById(previewId);
    const hiddenEl = document.getElementById(hiddenInputId);
    const placeholderEl = document.getElementById(placeholderId);

    if (inputEl) inputEl.value = '';
    if (hiddenEl) hiddenEl.value = '';
    if (previewEl) previewEl.style.display = 'none';
    if (placeholderEl) {
        placeholderEl.style.display = 'flex';
        placeholderEl.innerHTML = `
            <i class="fa-solid fa-cloud-arrow-up" style="font-size:1.6rem; color:var(--cyan); margin-bottom:6px;"></i>
            <div style="font-size:0.88rem; font-weight:600; color:var(--text-main);">انقر لاختيار صورة أو بنر عرض</div>
            <div style="font-size:0.75rem; color:var(--color-muted); margin-top:2px;">يدعم صور JPG, PNG, WEBP وبنرات العروض مع نص توضيحي (Caption)</div>
        `;
    }
}

// ================= MODAL HELPERS =================

function openModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.add('active');
}

function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.remove('active');
}

function showManageTagsModal() {
    renderTagsManagerList();
    openModal('tagsModal');
}

window.addEventListener('click', (e) => {
    if (e.target.classList.contains('modal')) {
        e.target.classList.remove('active');
    }
});

function showAlert(message, type = 'info') {
    const container = document.getElementById('alertContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `alert-toast alert-${type}`;

    const icons = {
        success: 'fa-circle-check',
        error: 'fa-circle-exclamation',
        warning: 'fa-triangle-exclamation',
        info: 'fa-circle-info'
    };

    toast.innerHTML = `
        <i class="fa-solid ${icons[type] || 'fa-bell'}"></i>
        <span>${escapeHtml(message)}</span>
    `;

    container.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.25s ease';
        setTimeout(() => toast.remove(), 250);
    }, 4500);
}

function escapeHtml(str) {
    if (!str) return '';
    return str.toString()
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function escapeForJs(str) {
    if (!str) return '';
    return str.toString()
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '');
}

// ================= GUIDE & ANTI-BAN HELPERS =================

function runSafetyCalculator() {
    const ageEl = document.getElementById('guideCalcAccountAge');
    const audienceEl = document.getElementById('guideCalcAudienceType');
    const contentEl = document.getElementById('guideCalcContentType');

    const capEl = document.getElementById('calcResDailyCap');
    const delayEl = document.getElementById('calcResDelay');
    const batchEl = document.getElementById('calcResBatch');
    const restEl = document.getElementById('calcResRest');
    const adviceEl = document.getElementById('calcResAdvice');

    if (!ageEl || !audienceEl || !capEl) return;

    const age = ageEl.value;
    const audience = audienceEl.value;
    const contentType = contentEl ? contentEl.value : 'text';

    let dailyCap = '70 - 90 رسالة';
    let delay = '15 - 25 ثانية';
    let batch = '15 رسالة';
    let rest = '10 دقائق';
    let advice = 'نصيحة السلامة: قسّم الـ 70 رسالة على جولتين (35 الساعة 11:00 صباحاً و 35 الساعة 6:00 مساءً) لحماية الرقم بنسبة 100%. استخدم عبارة دعوة للرد في آخر الرسالة.';

    if (age === 'new') {
        dailyCap = '25 - 40 رسالة';
        delay = '20 - 35 ثانية';
        batch = '10 رسائل';
        rest = '15 دقيقة';
        advice = '⚠️ تنبيه الخط الجديد / العائد من تقييد: ابدأ بـ 25 رسالة فقط في اليوم الأول، مع فواصل متباعدة وفترات تبريد طويلة، ثم زِد تدريجياً خلال أسبوعين.';
    } else if (audience === 'saved') {
        dailyCap = '150 - 250 رسالة';
        delay = '10 - 18 ثانية';
        batch = '20 رسالة';
        rest = '5 دقائق';
        advice = '✨ جمهور مسجل بالاسم: نسبة الحظر ضئيلة جداً لأن الطرفين مسجلين بعضهم. ومع ذلك يُفضل ألا تتجاوز 200 رسالة يومياً لكل خط تجنباً لأي ضغط غير معتاد.';
    }

    if (contentType === 'image') {
        advice += '<br><strong>ملاحظة الوسائط (الصور):</strong> محرك WHBot يغير البصمة الرقمية للصور تلقائياً (Unique Salt SHA-256) حتى لا تظهر نفس الصورة مكررة على سيرفرات واتساب.';
    }

    capEl.textContent = dailyCap;
    delayEl.textContent = delay;
    batchEl.textContent = batch;
    restEl.textContent = rest;
    adviceEl.innerHTML = advice;
}

function applyCalculatedPlanToCampaign() {
    const ageEl = document.getElementById('guideCalcAccountAge');
    const audienceEl = document.getElementById('guideCalcAudienceType');
    const age = ageEl ? ageEl.value : 'established';
    const audience = audienceEl ? audienceEl.value : 'unsaved';

    showCreateCampaignModal();

    const minDelay = document.getElementById('campMinDelay');
    const maxDelay = document.getElementById('campMaxDelay');
    const batchSize = document.getElementById('campBatchSize');
    const restMinutes = document.getElementById('campRestMinutes');
    const limitType = document.getElementById('campLimitType');
    const limitVal = document.getElementById('campLimitValue');
    const targetType = document.getElementById('campTargetType');
    const titleInput = document.getElementById('campTitle');

    if (age === 'new') {
        if (minDelay) minDelay.value = 20;
        if (maxDelay) maxDelay.value = 35;
        if (batchSize) batchSize.value = 10;
        if (restMinutes) restMinutes.value = 15;
        if (limitType) limitType.value = 'count';
        if (limitVal) limitVal.value = 30;
        if (titleInput) titleInput.value = `حملة إحماء آمنة (خط جديد) - ${new Date().toLocaleDateString('ar-EG')}`;
    } else if (audience === 'unsaved') {
        if (minDelay) minDelay.value = 15;
        if (maxDelay) maxDelay.value = 25;
        if (batchSize) batchSize.value = 15;
        if (restMinutes) restMinutes.value = 10;
        if (limitType) limitType.value = 'count';
        if (limitVal) limitVal.value = 70;
        if (titleInput) titleInput.value = `حملة آمنة (أرقام غير مسجلة) - ${new Date().toLocaleDateString('ar-EG')}`;
    } else {
        if (minDelay) minDelay.value = 10;
        if (maxDelay) maxDelay.value = 18;
        if (batchSize) batchSize.value = 20;
        if (restMinutes) restMinutes.value = 5;
        if (limitType) limitType.value = 'count';
        if (limitVal) limitVal.value = 150;
        if (titleInput) titleInput.value = `حملة عملاء مسجلين - ${new Date().toLocaleDateString('ar-EG')}`;
    }

    if (targetType) {
        targetType.value = audience === 'saved' ? 'saved_only' : 'individuals';
        toggleCampaignTargetUI();
    }

    handleCampLimitTypeChange();
    updateCampTargetPreview();
    showAlert('تم تطبيق إعدادات الأمان الموصى بها في إعدادات الحملة بنجاح!', 'success');
}

async function copyTextToClipboard(text) {
    if (!text) return false;
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        } else {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.style.position = 'fixed';
            textarea.style.left = '-9999px';
            document.body.appendChild(textarea);
            textarea.focus();
            textarea.select();
            const success = document.execCommand('copy');
            textarea.remove();
            return success;
        }
    } catch (e) {
        console.error('Clipboard copy failed:', e);
        return false;
    }
}

async function copyTemplateText(id) {
    const el = document.getElementById(`tplText${id}`);
    const btn = document.getElementById(`btnCopyTpl${id}`);
    if (!el) return;

    const ok = await copyTextToClipboard(el.innerText || el.textContent);
    if (ok) {
        showAlert('تم نسخ قالب الرسالة بنجاح!', 'success');
        if (btn) {
            const oldHtml = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-check text-emerald"></i> تم النسخ!';
            setTimeout(() => { btn.innerHTML = oldHtml; }, 2000);
        }
    } else {
        showAlert('تعذر النسخ التلقائي، يرجى تظليل النص ونسخه يدوياً.', 'warning');
    }
}

async function copySupportAppealText() {
    const el = document.getElementById('supportAppealText');
    const btn = document.getElementById('btnCopySupportAppeal');
    if (!el) return;

    const ok = await copyTextToClipboard(el.innerText || el.textContent);
    if (ok) {
        showAlert('تم نسخ رسالة الدعم الفني باللغتين بنجاح!', 'success');
        if (btn) {
            const oldHtml = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-check text-emerald"></i> تم النسخ بنجاح!';
            setTimeout(() => { btn.innerHTML = oldHtml; }, 2000);
        }
    } else {
        showAlert('تعذر النسخ التلقائي، يرجى تظليل النص ونسخه يدوياً.', 'warning');
    }
}

// ================= CAMPAIGN REMINDERS & TRADING PEAK ALERTS =================

let upcomingReminders = [];
let lastChimedReminderId = null;

function playChimeSound() {
    if (localStorage.getItem('whbot_audio_chime') === 'muted') return;
    try {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
        osc.frequency.exponentialRampToValueAtTime(659.25, ctx.currentTime + 0.15); // E5
        gain.gain.setValueAtTime(0.18, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.85);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.9);
    } catch (e) {
        console.log('Audio chime error:', e);
    }
}

function toggleAudioChime() {
    const isMuted = localStorage.getItem('whbot_audio_chime') === 'muted';
    const icon = document.getElementById('audioChimeIcon');
    const btn = document.getElementById('audioChimeToggleBtn');
    if (isMuted) {
        localStorage.removeItem('whbot_audio_chime');
        if (icon) icon.className = 'fa-solid fa-volume-high text-emerald';
        if (btn) btn.title = 'تم تفعيل التنبيه الصوتي (اضغط للكتم)';
        playChimeSound();
        showAlert('تم تفعيل جرس التنبيه الصوتي بنجاح!', 'success');
    } else {
        localStorage.setItem('whbot_audio_chime', 'muted');
        if (icon) icon.className = 'fa-solid fa-volume-xmark text-muted';
        if (btn) btn.title = 'التنبيه الصوتي مكتوم (اضغط للتفعيل)';
        showAlert('تم كتم التنبيه الصوتي.', 'info');
    }
}

function initAudioChimeState() {
    const isMuted = localStorage.getItem('whbot_audio_chime') === 'muted';
    const icon = document.getElementById('audioChimeIcon');
    const btn = document.getElementById('audioChimeToggleBtn');
    if (icon) {
        icon.className = isMuted ? 'fa-solid fa-volume-xmark text-muted' : 'fa-solid fa-volume-high text-emerald';
    }
    if (btn) {
        btn.title = isMuted ? 'التنبيه الصوتي مكتوم (اضغط للتفعيل)' : 'التنبيه الصوتي مفعل (اضغط للكتم)';
    }
}

async function requestNotificationPermission() {
    if ('Notification' in window && Notification.permission === 'default') {
        try {
            await Notification.requestPermission();
        } catch (_) {}
    }
}

async function fetchCampaignReminders() {
    try {
        const query = activeAccountId ? `?accountId=${activeAccountId}` : '';
        const res = await fetch(`/api/campaigns/reminders${query}`);
        const data = await res.json();
        if (!data.success) return;

        upcomingReminders = data.reminders || [];
        const peakAlert = data.peakAlert;

        const banner = document.getElementById('campaignReminderBanner');
        const badge = document.getElementById('tickerBadge');
        const badgeText = document.getElementById('tickerBadgeText');
        const titleEl = document.getElementById('tickerTitle');
        const msgEl = document.getElementById('tickerMessage');
        const runNowBtn = document.getElementById('tickerRunNowBtn');
        const countBadge = document.getElementById('reminderCountBadge');

        if (countBadge) {
            if (upcomingReminders.length > 0) {
                countBadge.textContent = upcomingReminders.length;
                countBadge.style.display = 'inline-block';
            } else {
                countBadge.style.display = 'none';
            }
        }

        if (!banner) return;

        if (upcomingReminders.length > 0) {
            const nextCamp = upcomingReminders[0];
            const mins = nextCamp.minutes_left !== null ? nextCamp.minutes_left : 999;

            banner.style.display = 'block';
            banner.dataset.campaignId = nextCamp.id;

            if (mins <= 0) {
                badge.className = 'ticker-badge bg-danger text-white';
                badgeText.textContent = 'حان موعد الإطلاق الآن!';
                titleEl.textContent = `حملة: "${nextCamp.title}"`;
                msgEl.textContent = `موعد إطلاق الحملة المحدد حل الآن لفرع (${nextCamp.account_name || 'الفرع'}). اضغط للبدء الفوري.`;
                if (runNowBtn) {
                    runNowBtn.style.display = 'inline-flex';
                    runNowBtn.onclick = () => runCampaignDirectly(nextCamp.id);
                }

                if (lastChimedReminderId !== `due_${nextCamp.id}`) {
                    lastChimedReminderId = `due_${nextCamp.id}`;
                    playChimeSound();
                    if ('Notification' in window && Notification.permission === 'granted') {
                        new Notification(`موعد إطلاق الحملة: ${nextCamp.title}`, {
                            body: `حان موعد إرسال الحملة لفرع ${nextCamp.account_name || ''} الآن!`,
                            icon: '/favicon.ico'
                        });
                    }
                }
            } else if (mins <= 60) {
                badge.className = 'ticker-badge';
                badgeText.textContent = `⏳ متبقي ${mins} دقيقة`;
                titleEl.textContent = `تذكير: "${nextCamp.title}"`;
                msgEl.textContent = `مجدولة للإرسال عبر (${nextCamp.account_name || 'الفرع'}) بعد ${mins} دقيقة (${new Date(nextCamp.scheduled_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}).`;
                if (runNowBtn) {
                    runNowBtn.style.display = 'inline-flex';
                    runNowBtn.onclick = () => runCampaignDirectly(nextCamp.id);
                }

                if ((mins === 15 || mins === 5) && lastChimedReminderId !== `remind_${nextCamp.id}_${mins}`) {
                    lastChimedReminderId = `remind_${nextCamp.id}_${mins}`;
                    playChimeSound();
                    if ('Notification' in window && Notification.permission === 'granted') {
                        new Notification(`⏳ اقترب موعد الحملة: ${nextCamp.title}`, {
                            body: `متبقي ${mins} دقيقة على انطلاق الحملة.`,
                            icon: '/favicon.ico'
                        });
                    }
                }
            } else {
                badge.className = 'ticker-badge';
                badgeText.textContent = 'الحملة القادمة';
                titleEl.textContent = nextCamp.title;
                msgEl.textContent = `مجدولة في: ${new Date(nextCamp.scheduled_at).toLocaleDateString('ar-EG')} - ${new Date(nextCamp.scheduled_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })} للفرع (${nextCamp.account_name || 'الحالي'}).`;
                if (runNowBtn) runNowBtn.style.display = 'none';
            }
        } else if (peakAlert && peakAlert.isPeak) {
            banner.style.display = 'block';
            badge.className = 'ticker-badge bg-emerald text-white';
            badgeText.textContent = peakAlert.badge;
            titleEl.textContent = peakAlert.title;
            msgEl.textContent = peakAlert.message;
            if (runNowBtn) runNowBtn.style.display = 'none';
        } else {
            banner.style.display = 'none';
        }
    } catch (e) {
        console.error('Error fetching campaign reminders:', e);
    }
}

function dismissReminderTicker() {
    const banner = document.getElementById('campaignReminderBanner');
    if (banner) banner.style.display = 'none';
}

function scrollToReminderOrCampaigns() {
    switchTab('campaigns');
}

function openUpcomingCampaignDetails() {
    switchTab('campaigns');
}

function runUpcomingCampaignNow() {
    const banner = document.getElementById('campaignReminderBanner');
    const campId = banner ? banner.dataset.campaignId : null;
    if (campId) {
        runCampaignDirectly(campId);
    } else {
        switchTab('campaigns');
    }
}

// ================= AUTO-REPLY (CHATBOT PER BRANCH) =================

let autoRepliesList = [];

async function loadAutoReplies() {
    const listEl = document.getElementById('autoRepliesList');
    const badgeEl = document.getElementById('autoRepliesBranchBadge');
    const countEl = document.getElementById('autoRepliesCount');
    const acc = accountsList.find(a => a.id === Number(activeAccountId));

    if (badgeEl) badgeEl.textContent = acc ? acc.name : 'الفرع الحالي';

    try {
        const res = await fetch(`/api/auto-replies?accountId=${activeAccountId || 1}`);
        const data = await res.json();
        if (data.success) {
            autoRepliesList = data.rules || [];
            if (countEl) countEl.textContent = autoRepliesList.length;
            const navBadge = document.getElementById('navAutoReplyCount');
            if (navBadge) navBadge.textContent = autoRepliesList.length;

            if (!listEl) return;

            if (autoRepliesList.length === 0) {
                listEl.innerHTML = `
                    <div class="empty-state p-4 text-center">
                        <i class="fa-solid fa-robot text-muted" style="font-size:36px; margin-bottom:12px;"></i>
                        <h4>لا توجد قواعد رد آلي لهذا الفرع بعد</h4>
                        <p class="text-muted mt-1">أضف كلمات مفتاحية مثل "سعر، اسعار، بكام، العنوان" للرد التلقائي الفوري على استفسارات الزبائن.</p>
                        <button class="btn btn-primary mt-3" onclick="showCreateAutoReplyModal()">
                            <i class="fa-solid fa-plus"></i> إضافة أول قاعدة للفرع
                        </button>
                    </div>
                `;
                return;
            }

            let html = '';
            autoRepliesList.forEach(r => {
                const keywords = r.keywords.split(',').map(k => k.trim()).filter(Boolean);
                const chipsHtml = keywords.map(k => `<span class="rule-keyword-chip">${escapeHtml(k)}</span>`).join('');
                const hasMedia = Boolean(r.media_path);

                html += `
                    <div class="auto-reply-card">
                        <div class="auto-reply-main">
                            <div class="auto-reply-header">
                                <h4>${escapeHtml(r.title)}</h4>
                                <span class="badge ${r.match_type === 'exact' ? 'badge-cyan' : 'badge-emerald'}">
                                    ${r.match_type === 'exact' ? 'تطابق تام' : 'يحتوي على'}
                                </span>
                                ${hasMedia ? '<span class="badge badge-cyan"><i class="fa-solid fa-image"></i> مرفق صورة</span>' : ''}
                                ${r.is_active ? '<span class="badge badge-emerald">نشطة</span>' : '<span class="badge" style="background:var(--color-rule-strong); color:var(--color-muted);">متوقفة</span>'}
                            </div>
                            <div class="rule-keywords-row">
                                <span class="text-muted text-sm" style="margin-left:6px;"><i class="fa-solid fa-key"></i> الكلمات:</span>
                                ${chipsHtml}
                            </div>
                            <div class="rule-reply-preview">${escapeHtml(r.reply_text)}</div>
                        </div>
                        <div class="auto-reply-actions">
                            <button class="btn btn-sm ${r.is_active ? 'btn-outline' : 'btn-success'}" onclick="handleToggleAutoReply(${r.id})" title="${r.is_active ? 'تعطيل القاعدة مؤقتاً' : 'تفعيل القاعدة'}">
                                <i class="fa-solid ${r.is_active ? 'fa-pause' : 'fa-play'}"></i>
                            </button>
                            <button class="btn btn-sm btn-secondary" onclick="showEditAutoReplyModal(${r.id})" title="تعديل">
                                <i class="fa-solid fa-pen"></i>
                            </button>
                            <button class="btn btn-sm btn-danger" onclick="handleDeleteAutoReply(${r.id})" title="حذف">
                                <i class="fa-solid fa-trash"></i>
                            </button>
                        </div>
                    </div>
                `;
            });

            listEl.innerHTML = html;
        }
    } catch (e) {
        console.error('Error loading auto-replies:', e);
        if (listEl) listEl.innerHTML = `<p class="text-danger p-3">فشل تحميل قواعد الرد الآلي: ${e.message}</p>`;
    }
}

function showCreateAutoReplyModal() {
    document.getElementById('autoReplyModalTitle').innerHTML = '<i class="fa-solid fa-robot text-emerald"></i> إضافة قاعدة رد آلي للفرع';
    document.getElementById('autoReplyId').value = '';
    document.getElementById('autoReplyTitle').value = '';
    document.getElementById('autoReplyKeywords').value = '';
    document.getElementById('autoReplyMatchType').value = 'contains';
    document.getElementById('autoReplyText').value = '';
    document.getElementById('autoReplyMediaPath').value = '';
    document.getElementById('autoReplyMediaStatus').textContent = 'لا يوجد ملف مرفق';
    document.getElementById('autoReplyIsActive').checked = true;

    const sel = document.getElementById('autoReplyAccountId');
    if (sel) {
        sel.innerHTML = '';
        accountsList.forEach(a => {
            sel.innerHTML += `<option value="${a.id}">${escapeHtml(a.name)} ${a.phone ? `(${a.phone})` : ''}</option>`;
        });
        sel.value = activeAccountId || (accountsList[0] ? accountsList[0].id : 1);
    }

    openModal('autoReplyModal');
}

function showEditAutoReplyModal(ruleId) {
    const rule = autoRepliesList.find(r => r.id === ruleId);
    if (!rule) return;

    document.getElementById('autoReplyModalTitle').innerHTML = '<i class="fa-solid fa-pen text-emerald"></i> تعديل قاعدة الرد الآلي';
    document.getElementById('autoReplyId').value = rule.id;
    document.getElementById('autoReplyTitle').value = rule.title;
    document.getElementById('autoReplyKeywords').value = rule.keywords;
    document.getElementById('autoReplyMatchType').value = rule.match_type || 'contains';
    document.getElementById('autoReplyText').value = rule.reply_text;
    document.getElementById('autoReplyMediaPath').value = rule.media_path || '';
    document.getElementById('autoReplyMediaStatus').textContent = rule.media_path ? 'مرفق صورة محفوظة' : 'لا يوجد ملف مرفق';
    document.getElementById('autoReplyIsActive').checked = Boolean(rule.is_active);

    const sel = document.getElementById('autoReplyAccountId');
    if (sel) {
        sel.innerHTML = '';
        accountsList.forEach(a => {
            sel.innerHTML += `<option value="${a.id}">${escapeHtml(a.name)} ${a.phone ? `(${a.phone})` : ''}</option>`;
        });
        sel.value = rule.account_id || activeAccountId;
    }

    openModal('autoReplyModal');
}

async function handleAutoReplyMediaUpload(input) {
    if (!input.files || !input.files[0]) return;
    const file = input.files[0];
    const statusEl = document.getElementById('autoReplyMediaStatus');
    const pathInput = document.getElementById('autoReplyMediaPath');

    statusEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جاري رفع الصورة...';

    const formData = new FormData();
    formData.append('media', file);

    try {
        const res = await fetch('/api/upload', { method: 'POST', body: formData });
        const data = await res.json();
        if (data.success) {
            pathInput.value = data.filePath;
            statusEl.innerHTML = `<span class="text-emerald"><i class="fa-solid fa-check"></i> تم رفع الصورة: ${data.originalname}</span>`;
        } else {
            statusEl.innerHTML = `<span class="text-danger">فشل الرفع: ${data.error}</span>`;
        }
    } catch (e) {
        statusEl.innerHTML = `<span class="text-danger">خطأ: ${e.message}</span>`;
    }
}

async function handleSaveAutoReply(e) {
    e.preventDefault();
    const id = document.getElementById('autoReplyId').value;
    const account_id = document.getElementById('autoReplyAccountId').value;
    const title = document.getElementById('autoReplyTitle').value.trim();
    const keywords = document.getElementById('autoReplyKeywords').value.trim();
    const match_type = document.getElementById('autoReplyMatchType').value;
    const reply_text = document.getElementById('autoReplyText').value.trim();
    const media_path = document.getElementById('autoReplyMediaPath').value.trim();
    const is_active = document.getElementById('autoReplyIsActive').checked ? 1 : 0;
    const saveBtn = document.getElementById('saveAutoReplyBtn');

    if (!title || !keywords || !reply_text) {
        return showAlert('العنوان والكلمات المفتاحية ونص الرد مطلوبة', 'error');
    }

    try {
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جاري الحفظ...';

        const url = id ? `/api/auto-replies/${id}` : '/api/auto-replies';
        const method = id ? 'PUT' : 'POST';

        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account_id, title, keywords, match_type, reply_text, media_path, is_active })
        });
        const data = await res.json();
        if (data.success) {
            showAlert('تم حفظ قاعدة الرد الآلي بنجاح!', 'success');
            closeModal('autoReplyModal');
            loadAutoReplies();
        } else {
            showAlert(data.error || 'فشل حفظ القاعدة', 'error');
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    } finally {
        saveBtn.disabled = false;
        saveBtn.innerHTML = '<i class="fa-solid fa-check"></i> حفظ قاعدة الرد';
    }
}

async function handleToggleAutoReply(ruleId) {
    try {
        const res = await fetch(`/api/auto-replies/${ruleId}/toggle`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم تغيير حالة القاعدة بنجاح!', 'info');
            loadAutoReplies();
        }
    } catch (e) {
        showAlert('فشل التعديل: ' + e.message, 'error');
    }
}

async function handleDeleteAutoReply(ruleId) {
    if (!confirm('هل أنت متأكد من رغبتك في حذف قاعدة الرد الآلي هذه؟')) return;
    try {
        const res = await fetch(`/api/auto-replies/${ruleId}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showAlert('تم حذف القاعدة بنجاح!', 'success');
            loadAutoReplies();
        }
    } catch (e) {
        showAlert('فشل الحذف: ' + e.message, 'error');
    }
}

async function testAutoReplyPhrase() {
    const input = document.getElementById('botTestInput');
    const resultBox = document.getElementById('botTestResult');
    if (!input || !resultBox) return;

    const message = input.value.trim();
    if (!message) return showAlert('اكتب عبارة للتجربة أولاً', 'warning');

    resultBox.style.display = 'block';
    resultBox.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-cyan"></i> جاري فحص ومطابقة العبارة مع قواعد الفرع...';

    try {
        const res = await fetch('/api/auto-replies/test-match', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account_id: activeAccountId, message })
        });
        const data = await res.json();
        if (data.success) {
            if (data.matched) {
                resultBox.innerHTML = `
                    <div style="color:var(--color-success); font-weight:700; margin-bottom:6px;">
                        <i class="fa-solid fa-circle-check"></i> تطابقت بنجاح مع قاعدة: "${escapeHtml(data.ruleTitle)}"
                    </div>
                    <div style="background:var(--tint-success-soft); border-right:3px solid var(--color-success); padding:8px 12px; border-radius:4px; color:var(--color-ink);">
                        <strong>رد البوت على العميل:</strong><br>
                        ${escapeHtml(data.replyText)}
                        ${data.mediaPath ? '<br><small class="text-cyan"><i class="fa-solid fa-image"></i> + صورة مرفقة</small>' : ''}
                    </div>
                `;
            } else {
                resultBox.innerHTML = `
                    <div style="color:var(--color-warning); font-weight:700;">
                        <i class="fa-solid fa-circle-exclamation"></i> ${data.message}
                    </div>
                    <small class="text-muted">نصيحة: تأكد من إضافة الكلمة في حقل الكلمات المفتاحية لأي قاعدة من قواعد هذا الفرع.</small>
                `;
            }
        }
    } catch (e) {
        resultBox.innerHTML = `<span class="text-danger">خطأ: ${e.message}</span>`;
    }
}

// ================= LIVE WEB INBOX =================

let inboxConversations = [];
let currentInboxJid = null;
let currentInboxCustomer = null;
let inboxAttachedMediaPath = null;

async function loadInboxConversations() {
    const listEl = document.getElementById('inboxConversationsList');
    const branchNameEl = document.getElementById('inboxCurrentBranchName');
    const acc = accountsList.find(a => a.id === Number(activeAccountId));

    if (branchNameEl) branchNameEl.textContent = acc ? acc.name : 'الفرع الحالي';

    try {
        const res = await fetch(`/api/inbox/conversations?accountId=${activeAccountId || 1}`);
        const data = await res.json();
        if (data.success) {
            inboxConversations = data.conversations || [];
            renderInboxConversationsList();

            const totalUnread = inboxConversations.reduce((sum, c) => sum + (Number(c.unread_count) || 0), 0);
            const navBadge = document.getElementById('navInboxCount');
            if (navBadge) {
                navBadge.textContent = totalUnread;
                navBadge.style.display = totalUnread > 0 ? 'inline-block' : 'none';
            }
        }
    } catch (e) {
        console.error('Error loading inbox conversations:', e);
        if (listEl) listEl.innerHTML = `<p class="text-danger p-3">فشل تحميل المحادثات: ${e.message}</p>`;
    }
}

function renderInboxConversationsList(filteredList = null) {
    const listEl = document.getElementById('inboxConversationsList');
    if (!listEl) return;

    const list = filteredList || inboxConversations;
    if (list.length === 0) {
        listEl.innerHTML = `
            <div class="empty-state p-4 text-center">
                <i class="fa-solid fa-comments text-muted" style="font-size:32px; margin-bottom:10px;"></i>
                <p class="text-muted">لا توجد محادثات واردة بعد لهذا الفرع.</p>
                <small class="text-muted">أي رسالة يرسلها الزبائن ستظهر هنا فوراً في الوقت الفعلي.</small>
            </div>
        `;
        return;
    }

    let html = '';
    list.forEach(c => {
        const isActive = currentInboxJid === c.jid;
        const timeStr = c.last_timestamp ? new Date(c.last_timestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '';
        const unreadBadge = Number(c.unread_count) > 0 ? `<span class="inbox-unread-badge">${c.unread_count}</span>` : '';
        const fromMeIcon = c.last_from_me ? '<i class="fa-solid fa-check-double text-emerald" style="font-size:11px; margin-left:3px;"></i> ' : '';
        const preview = c.last_message || (c.last_media ? 'صورة مرفقة' : 'لا توجد معاينة للرسالة');

        html += `
            <div class="inbox-conv-item ${isActive ? 'active' : ''}" onclick="openInboxConversation('${escapeHtml(c.jid)}')">
                <div class="inbox-conv-avatar">
                    <i class="fa-solid fa-user"></i>
                </div>
                <div class="inbox-conv-body">
                    <div class="inbox-conv-header">
                        <strong class="inbox-conv-name">${escapeHtml(c.display_name || c.phone)}</strong>
                        <span class="inbox-conv-time">${timeStr}</span>
                    </div>
                    <div class="inbox-conv-footer">
                        <span class="inbox-conv-msg">${fromMeIcon}${escapeHtml(preview)}</span>
                        ${unreadBadge}
                    </div>
                </div>
            </div>
        `;
    });

    listEl.innerHTML = html;
}

function filterInboxConversations(query) {
    if (!query || !query.trim()) {
        renderInboxConversationsList();
        return;
    }
    const q = query.trim().toLowerCase();
    const filtered = inboxConversations.filter(c => {
        return (c.display_name && c.display_name.toLowerCase().includes(q)) ||
               (c.phone && c.phone.includes(q)) ||
               (c.last_message && c.last_message.toLowerCase().includes(q));
    });
    renderInboxConversationsList(filtered);
}

async function openInboxConversation(jid) {
    currentInboxJid = jid;
    const emptyView = document.getElementById('inboxEmptyView');
    const activeView = document.getElementById('inboxActiveChat');
    const stream = document.getElementById('inboxMessagesStream');
    const nameEl = document.getElementById('inboxActiveName');
    const phoneEl = document.getElementById('inboxActivePhone');
    const tagEl = document.getElementById('inboxActiveTag');
    const openWpBtn = document.getElementById('inboxOpenWhatsAppBtn');

    if (emptyView) emptyView.style.display = 'none';
    if (activeView) activeView.style.display = 'flex';

    document.querySelectorAll('.inbox-conv-item').forEach(el => el.classList.remove('active'));

    const conv = inboxConversations.find(c => c.jid === jid);
    if (conv) {
        currentInboxCustomer = conv;
        if (nameEl) nameEl.textContent = conv.display_name || conv.phone;
        if (phoneEl) phoneEl.textContent = conv.phone;
        if (tagEl) tagEl.textContent = conv.tag || 'عميل';
        if (openWpBtn) {
            openWpBtn.onclick = () => window.open(`https://web.whatsapp.com/send?phone=${conv.phone}`, '_blank');
        }
    }

    if (stream) {
        stream.innerHTML = '<div class="text-center p-4"><i class="fa-solid fa-spinner fa-spin text-muted" style="font-size:20px;"></i></div>';
    }

    try {
        const res = await fetch(`/api/inbox/messages?accountId=${activeAccountId || 1}&jid=${encodeURIComponent(jid)}`);
        const data = await res.json();
        if (data.success) {
            renderInboxMessages(data.messages || []);
            if (conv) conv.unread_count = 0;
            renderInboxConversationsList();
        }
    } catch (e) {
        if (stream) stream.innerHTML = `<p class="text-danger p-3">فشل تحميل الرسائل: ${e.message}</p>`;
    }
}

function renderInboxMessages(messages) {
    const stream = document.getElementById('inboxMessagesStream');
    if (!stream) return;

    if (messages.length === 0) {
        stream.innerHTML = '<p class="text-muted text-center p-4">لا توجد رسائل سابقة في هذه المحادثة.</p>';
        return;
    }

    let html = '';
    messages.forEach(m => {
        const isMe = Boolean(m.from_me);
        const timeStr = m.timestamp ? new Date(m.timestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '';
        const mediaImg = m.media_path ? `<img src="${m.media_path.startsWith('/') ? m.media_path : '/' + m.media_path}" class="chat-media-img" onclick="window.open(this.src, '_blank')">` : '';
        const messageText = escapeHtml(m.message_text || (m.media_path ? '' : 'رسالة بدون نص'))
            .replace(/\*(.+?)\*/g, '<strong>$1</strong>')
            .replace(/_(.+?)_/g, '<em>$1</em>')
            .replace(/~(.+?)~/g, '<s>$1</s>')
            .replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);

        html += `
            <div class="chat-msg ${isMe ? 'chat-msg-outbound' : 'chat-msg-inbound'}">
                <div class="chat-bubble">
                    ${mediaImg}
                    <div class="chat-message-text">${messageText}</div>
                    <div class="chat-meta">
                        <span>${timeStr}</span>
                        ${isMe ? '<i class="fa-solid fa-check-double text-white"></i>' : ''}
                    </div>
                </div>
            </div>
        `;
    });

    stream.innerHTML = html;
    requestAnimationFrame(() => {
        stream.scrollTop = stream.scrollHeight;
        requestAnimationFrame(() => {
            stream.scrollTop = stream.scrollHeight;
        });
    });
}

function insertQuickReply(text) {
    const textarea = document.getElementById('inboxReplyText');
    if (textarea) {
        textarea.value = text;
        textarea.focus();
    }
}

function handleInboxTextareaKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSendInboxReply(e);
    }
}

async function handleInboxMediaSelected(input) {
    if (!input.files || !input.files[0]) return;
    const file = input.files[0];
    const preview = document.getElementById('inboxMediaPreview');
    const nameSpan = document.getElementById('inboxMediaFileName');

    if (nameSpan) nameSpan.textContent = `جاري رفع: ${file.name}...`;
    if (preview) preview.style.display = 'flex';

    const formData = new FormData();
    formData.append('media', file);

    try {
        const res = await fetch('/api/upload', { method: 'POST', body: formData });
        const data = await res.json();
        if (data.success) {
            inboxAttachedMediaPath = data.filePath;
            if (nameSpan) nameSpan.textContent = `مرفق: ${file.name}`;
        } else {
            showAlert('فشل رفع الملف: ' + data.error, 'error');
            clearInboxMediaAttachment();
        }
    } catch (e) {
        showAlert('خطأ: ' + e.message, 'error');
        clearInboxMediaAttachment();
    }
}

function clearInboxMediaAttachment() {
    inboxAttachedMediaPath = null;
    const input = document.getElementById('inboxMediaInput');
    const preview = document.getElementById('inboxMediaPreview');
    if (input) input.value = '';
    if (preview) preview.style.display = 'none';
}

async function handleSendInboxReply(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (!currentInboxJid) return showAlert('اختر محادثة أولاً للرد', 'warning');

    const textarea = document.getElementById('inboxReplyText');
    const sendBtn = document.getElementById('inboxSendBtn');
    const message = textarea ? textarea.value.trim() : '';
    const media_path = inboxAttachedMediaPath;

    if (!message && !media_path) return;

    try {
        if (sendBtn) sendBtn.disabled = true;

        const res = await fetch('/api/inbox/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                account_id: activeAccountId,
                jid: currentInboxJid,
                message,
                media_path
            })
        });
        const data = await res.json();
        if (data.success) {
            if (textarea) textarea.value = '';
            clearInboxMediaAttachment();

            const stream = document.getElementById('inboxMessagesStream');
            if (stream) {
                const timeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
                const mediaImg = media_path ? `<img src="${media_path.startsWith('/') ? media_path : '/' + media_path}" class="chat-media-img">` : '';
                stream.innerHTML += `
                    <div class="chat-msg chat-msg-outbound">
                        <div class="chat-bubble">
                            ${mediaImg}
                            ${escapeHtml(message)}
                            <div class="chat-meta">
                                <span>${timeStr}</span>
                                <i class="fa-solid fa-check-double text-white"></i>
                            </div>
                        </div>
                    </div>
                `;
                stream.scrollTop = stream.scrollHeight;
            }

            const conv = inboxConversations.find(c => c.jid === currentInboxJid);
            if (conv) {
                conv.last_message = message || 'صورة مرفقة';
                conv.last_from_me = 1;
                conv.last_timestamp = Date.now();
                renderInboxConversationsList();
            }
        } else {
            showAlert(data.error || 'فشل إرسال الرد', 'error');
        }
    } catch (err) {
        showAlert('خطأ: ' + err.message, 'error');
    } finally {
        if (sendBtn) sendBtn.disabled = false;
        if (textarea) textarea.focus();
    }
}

function initInboxSocketListener() {
    socket.on('inbox_message_received', (data) => {
        if (Number(data.accountId) !== Number(activeAccountId)) return;

        const msg = data.message;
        if (currentInboxJid && currentInboxJid === msg.jid) {
            const stream = document.getElementById('inboxMessagesStream');
            if (stream) {
                const isMe = Boolean(msg.from_me);
                const timeStr = msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '';
                const mediaImg = msg.media_path ? `<img src="${msg.media_path.startsWith('/') ? msg.media_path : '/' + msg.media_path}" class="chat-media-img">` : '';

                stream.innerHTML += `
                    <div class="chat-msg ${isMe ? 'chat-msg-outbound' : 'chat-msg-inbound'}">
                        <div class="chat-bubble">
                            ${mediaImg}
                            ${escapeHtml(msg.message_text)}
                            <div class="chat-meta">
                                <span>${timeStr}</span>
                                ${isMe ? '<i class="fa-solid fa-check-double text-white"></i>' : ''}
                            </div>
                        </div>
                    </div>
                `;
                stream.scrollTop = stream.scrollHeight;
            }
        }

        if (!msg.from_me) {
            playChimeSound();
        }

        loadInboxConversations();
    });
}
