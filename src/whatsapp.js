const { 
    default: makeWASocket, 
    useMultiFileAuthState, 
    DisconnectReason, 
    Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');
const db = require('./database');
const licensing = require('./licensing');
const PolymorphicEngine = require('./polymorphicEngine');
const aiBot = require('./aiBot');
const chatHistory = require('./chatHistory');

class MultiAccountWhatsAppService {
    constructor() {
        this.io = null;
        this.sessions = new Map();
        this.autoReplyCooldowns = new Map();
        this.baseAuthDir = path.join(require('./dataDir'), 'auth');

        if (!fs.existsSync(this.baseAuthDir)) {
            fs.mkdirSync(this.baseAuthDir, { recursive: true });
        }
    }


    setSocketIO(io) {
        this.io = io;
    }

    emit(event, data) {
        if (this.io) {
            this.io.emit(event, data);
        }
    }


    getAuthDirForAccount(sessionId) {
        const dir = path.join(this.baseAuthDir, `session_${sessionId}`);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        return dir;
    }

    getAccountSession(accountId) {
        const id = Number(accountId);
        if (!this.sessions.has(id)) {
            this.sessions.set(id, {
                sock: null,
                qrCodeDataUrl: null,
                isConnected: false,
                isConnecting: false,
                userInfo: null,
                profilePicUrl: null
            });
        }
        return this.sessions.get(id);
    }

    getStatus(accountId) {
        const id = Number(accountId);
        const session = this.getAccountSession(id);
        const account = db.getAccountById(id);

        return {
            accountId: id,
            accountName: account?.name || `رقم #${id}`,
            isConnected: session.isConnected,
            isConnecting: session.isConnecting,
            qrCode: session.qrCodeDataUrl,
            profilePicUrl: session.profilePicUrl || account?.profile_pic_url || '',
            userInfo: session.userInfo || (account ? { 
                phone: account.phone, 
                name: account.user_name,
                profilePicUrl: account.profile_pic_url
            } : null)
        };
    }

    getAllStatuses() {
        const accounts = db.getAllAccounts();
        return accounts.map(a => this.getStatus(a.id));
    }

    getConnectedAccountIds() {
        const statuses = this.getAllStatuses();
        return statuses.filter(s => s.isConnected).map(s => s.accountId);
    }

    async connectAccount(accountId, forceRestart = false) {
        const id = Number(accountId);
        const session = this.getAccountSession(id);
        const account = db.getAccountById(id);

        if (!account) {
            throw new Error(`الحساب رقم ${id} غير موجود.`);
        }

        licensing.assertCanConnectAccount(id, this.getConnectedAccountIds());

        // Cleanly terminate previous socket if force restart requested
        if (forceRestart && session.sock) {
            console.log(`[Account #${id} - ${account.name}] Force restart requested: closing previous socket.`);
            try {
                session.sock.ev.removeAllListeners();
                session.sock.end(undefined);
            } catch (e) {}
            session.sock = null;
            session.isConnecting = false;
            session.isConnected = false;
            session.qrCodeDataUrl = null;
            session.connectingStartedAt = 0;
        }

        // Prevent stuck connecting lock (auto reset after 30 seconds)
        if (session.isConnecting && !forceRestart) {
            const now = Date.now();
            if (session.connectingStartedAt && (now - session.connectingStartedAt > 30000)) {
                console.log(`[Account #${id} - ${account.name}] Previous connecting attempt timed out after 30s. Resetting.`);
                session.isConnecting = false;
            } else {
                return this.getStatus(id);
            }
        }

        if (session.isConnected && session.sock) {
            return this.getStatus(id);
        }

        session.isConnecting = true;
        session.connectingStartedAt = Date.now();
        this.emit('account_status_update', { 
            accountId: id, 
            status: 'connecting', 
            message: `جاري تهيئة الاتصال للحساب "${account.name}" بسرعة فائقة...` 
        });

        try {
            const authDir = this.getAuthDirForAccount(account.session_id);
            const { state, saveCreds } = await useMultiFileAuthState(authDir);
            const logger = pino({ level: 'silent' });

            const sock = makeWASocket({
                auth: {
                    creds: state.creds,
                    keys: state.keys
                },
                logger,
                printQRInTerminal: false,
                browser: Browsers.macOS('Desktop'),
                syncFullHistory: false, // CRITICAL: Stop downloading 100s of MBs of old history; connects in 1-2s!
                markOnlineOnConnect: true,
                connectTimeoutMs: 60000,
                defaultQueryTimeoutMs: 60000,
                keepAliveIntervalMs: 25000,
                generateHighQualityLinkPreview: false,
                getMessage: async (key) => ({ conversation: '' }),
                retryRequestDelayMs: 250
            });

            session.sock = sock;

            sock.ev.on('creds.update', saveCreds);

            sock.ev.on('connection.update', async (update) => {
                const { connection, lastDisconnect, qr } = update;

                if (qr) {
                    try {
                        session.qrCodeDataUrl = await QRCode.toDataURL(qr, {
                            scale: 8,
                            margin: 2,
                            color: { dark: '#0b141a', light: '#ffffff' }
                        });
                        session.isConnecting = false;
                        session.isConnected = false;
                        session.connectingStartedAt = 0;

                        db.updateAccountInfo(id, { status: 'scan_qr' });

                        console.log(`[Account #${id} - ${account.name}] QR Code ready.`);
                        this.emit('account_qr', { accountId: id, qr: session.qrCodeDataUrl });
                        this.emit('account_status_update', { 
                            accountId: id, 
                            status: 'scan_qr', 
                            message: `امسح رمز الـ QR من هاتف "${account.name}" لربط الحساب`,
                            qr: session.qrCodeDataUrl
                        });
                    } catch (err) {
                        console.error('Error rendering QR code for account ' + id, err);
                    }
                }

                if (connection === 'close') {
                    const statusCode = lastDisconnect?.error?.output?.statusCode;
                    const isLoggedOut = statusCode === DisconnectReason.loggedOut;
                    const wasConnected = session.isConnected;
                    const isRestartRequired = statusCode === DisconnectReason.restartRequired || statusCode === 515;

                    session.isConnecting = false;
                    session.isConnected = false;
                    session.connectingStartedAt = 0;
                    session.userInfo = null;
                    session.profilePicUrl = null;

                    console.log(`[Account #${id} - ${account.name}] connection closed. Status Code: ${statusCode} (Restart required: ${isRestartRequired})`);

                    // Check if account has saved credentials on disk
                    const authDir = this.getAuthDirForAccount(account.session_id);
                    const hasSavedCreds = fs.existsSync(path.join(authDir, 'creds.json'));

                    if (isLoggedOut) {
                        console.log(`[Account #${id}] WhatsApp server rejected session (401 Logged Out). Clearing invalidated auth for fresh scan.`);
                        this.clearAccountAuth(account.session_id);
                        session.qrCodeDataUrl = null;
                        db.updateAccountInfo(id, { status: 'disconnected' });
                        this.emit('account_status_update', { 
                            accountId: id, 
                            status: 'disconnected', 
                            message: `انقطع اتصال الحساب "${account.name}" من تطبيق الواتساب. يمكنك مسح رمز الـ QR مجدداً.` 
                        });
                    } else if (hasSavedCreds || wasConnected || isRestartRequired) {
                        // Persist session! Seamless quick reconnect
                        db.updateAccountInfo(id, { status: 'disconnected' });
                        const reconnectDelay = isRestartRequired ? 800 : 3500;
                        this.emit('account_status_update', { 
                            accountId: id, 
                            status: 'disconnected', 
                            message: `جاري إعادة اتصال الحساب "${account.name}" تلقائياً باستخدام الجلسة المحفوظة...` 
                        });
                        setTimeout(() => {
                            if (!session.isConnected && !session.isConnecting && licensing.getLicenseStatus().active) {
                                this.connectAccount(id).catch(err => {
                                    console.log(`[Account #${id}] Reconnect skipped:`, err.message);
                                });
                            }
                        }, reconnectDelay);
                    } else {
                        setTimeout(() => {
                            if (!session.isConnected && !session.isConnecting && licensing.getLicenseStatus().active) {
                                this.connectAccount(id).catch(err => {
                                    console.log(`[Account #${id}] Reconnect skipped:`, err.message);
                                });
                            }
                        }, 4000);
                    }
                } else if (connection === 'open') {
                    session.isConnecting = false;
                    session.isConnected = true;
                    session.connectingStartedAt = 0;
                    session.qrCodeDataUrl = null;

                    const userJid = sock.user?.id || '';
                    const cleanPhone = userJid.split(':')[0].split('@')[0];
                    const userName = sock.user?.name || cleanPhone;

                    // Fetch Profile Picture / Logo
                    let profilePicUrl = '';
                    try {
                        profilePicUrl = await sock.profilePictureUrl(userJid, 'image');
                    } catch (e) {
                        try {
                            profilePicUrl = await sock.profilePictureUrl(userJid, 'preview');
                        } catch (e2) {}
                    }

                    session.profilePicUrl = profilePicUrl;
                    session.userInfo = {
                        jid: userJid,
                        phone: cleanPhone,
                        name: userName,
                        profilePicUrl
                    };

                    const updates = { 
                        status: 'connected', 
                        phone: cleanPhone, 
                        user_name: userName,
                        profile_pic_url: profilePicUrl
                    };
                    if (account.name === 'الرقم الرئيسي' && userName) {
                        updates.name = userName;
                    }
                    db.updateAccountInfo(id, updates);

                    console.log(`[Account #${id} - ${account.name}] Connected: ${userName} (${cleanPhone}) with profile picture.`);

                    this.emit('account_status_update', { 
                        accountId: id, 
                        status: 'connected', 
                        message: `تم الاتصال بنجاح برقم: ${cleanPhone}`, 
                        user: session.userInfo 
                    });

                    // Sync contacts and groups
                    this.syncAccountContactsAndGroups(id);
                }
            });

            // History sync: keep the conversations, not just the contact list.
            sock.ev.on('messaging-history.set', ({ contacts, chats, messages }) => {
                if (contacts && Array.isArray(contacts)) {
                    this.handleContactsUpdate(id, contacts);
                }
                if (chats && Array.isArray(chats)) {
                    this.handleChatsUpdate(id, chats);
                }
                if (Array.isArray(messages) && messages.length > 0) {
                    try {
                        const saved = chatHistory.saveHistoryMessages(id, messages);
                        if (saved.added > 0) {
                            console.log(`[History] Account #${id}: kept ${saved.added}/${saved.scanned} messages from ${saved.chats} chats.`);
                            this.emit('history_synced', { accountId: id, ...saved });
                        }
                    } catch (err) {
                        console.error(`[History] Could not store history for account #${id}:`, err.message);
                    }
                }
            });

            sock.ev.on('contacts.upsert', (contacts) => this.handleContactsUpdate(id, contacts));
            sock.ev.on('contacts.update', (contacts) => this.handleContactsUpdate(id, contacts));
            sock.ev.on('contacts.set', ({ contacts }) => this.handleContactsUpdate(id, contacts));

            sock.ev.on('chats.upsert', (chats) => this.handleChatsUpdate(id, chats));
            sock.ev.on('chats.update', (chats) => this.handleChatsUpdate(id, chats));
            sock.ev.on('chats.set', ({ chats }) => this.handleChatsUpdate(id, chats));

            // Messages & Live Inbox & Auto-Reply Hook
            sock.ev.on('messages.upsert', async (m) => {
                if (m.type === 'notify' && Array.isArray(m.messages)) {
                    for (const msg of m.messages) {
                        const from = msg.key?.remoteJid;
                        if (!from || from.includes('status') || from.includes('broadcast') || from.endsWith('@lid')) {
                            continue;
                        }

                        const isFromMe = msg.key.fromMe ? 1 : 0;
                        const isGroup = from.endsWith('@g.us') ? 1 : 0;
                        const phone = isGroup ? from : from.split('@')[0];
                        const pushName = msg.pushName || (isGroup ? 'مجموعة واتساب' : phone);

                        if (isGroup) {
                            db.upsertContact(id, from, from, 'مجموعة واتساب', 1);
                        } else {
                            db.upsertContact(id, from, phone, pushName, 0);
                        }

                        const text = this.extractMessageText(msg);
                        if (text && text.trim()) {
                            const timestamp = msg.messageTimestamp ? Number(msg.messageTimestamp) * 1000 : Date.now();
                            
                            // Save into inbox_messages
                            const savedMsg = db.saveInboxMessage({
                                account_id: id,
                                jid: from,
                                phone: phone,
                                sender_name: pushName,
                                message_text: text.trim(),
                                media_path: null,
                                from_me: isFromMe,
                                timestamp: timestamp,
                                is_read: isFromMe ? 1 : 0,
                                wa_message_id: msg.key?.id || null
                            });

                            // Broadcast to live inbox UI
                            this.emit('inbox_message_received', {
                                accountId: id,
                                message: savedMsg
                            });

                            // Incoming customer message (not me, not group):
                            // the AI assistant owns the reply when it is active,
                            // otherwise the keyword rules answer as before.
                            if (!isFromMe && !isGroup) {
                                let aiHandled = false;
                                try {
                                    aiHandled = aiBot.handleIncoming({
                                        accountId: id,
                                        jid: from,
                                        phone,
                                        name: pushName,
                                        text: text.trim()
                                    });
                                } catch (err) {
                                    console.error(`[AIBot] Could not schedule reply for #${id}:`, err.message);
                                }

                                if (!aiHandled) {
                                    this.triggerAutoReplyIfMatched(id, from, phone, pushName, text.trim()).catch(err => {
                                        console.error(`[AutoReply] Error handling message for account #${id}:`, err.message);
                                    });
                                }
                            }
                        }
                    }
                }
            });

        } catch (error) {
            session.isConnecting = false;
            session.isConnected = false;
            console.error(`Failed to connect account #${id}:`, error);
            this.emit('account_status_update', { 
                accountId: id, 
                status: 'error', 
                message: `حدث خطأ أثناء الاتصال: ${error.message}` 
            });
        }

        return this.getStatus(id);
    }

    handleContactsUpdate(accountId, contacts) {
        if (!Array.isArray(contacts) || contacts.length === 0) return;

        const items = [];
        for (const c of contacts) {
            const jid = c.id;
            // Ignore LID identities or status broadcasts
            if (!jid || jid.includes('status') || jid.includes('broadcast') || jid.endsWith('@lid')) {
                continue;
            }

            const isGroup = jid.endsWith('@g.us') ? 1 : 0;
            const phone = isGroup ? jid : jid.split('@')[0];
            const savedName = c.name || c.verifiedName || c.notify || (isGroup ? 'مجموعة واتساب' : phone);
            items.push({ jid, phone, name: savedName, isGroup });
        }

        const addedCount = db.upsertContactsBatch(accountId, items);
        if (addedCount > 0) {
            this.emit('contacts_synced', { accountId, count: addedCount });
        }
    }

    handleChatsUpdate(accountId, chats) {
        if (!Array.isArray(chats) || chats.length === 0) return;

        const items = [];
        for (const chat of chats) {
            const jid = chat.id;
            if (!jid || jid.includes('status') || jid.includes('broadcast') || jid.endsWith('@lid')) {
                continue;
            }

            const isGroup = jid.endsWith('@g.us') ? 1 : 0;
            const phone = isGroup ? jid : jid.split('@')[0];
            const name = chat.name || (isGroup ? 'مجموعة واتساب' : phone);
            items.push({ jid, phone, name, isGroup });
        }

        const addedCount = db.upsertContactsBatch(accountId, items);
        if (addedCount > 0) {
            this.emit('contacts_synced', { accountId, count: addedCount });
        }
    }

    async syncAccountContactsAndGroups(accountId) {
        const id = Number(accountId);
        const session = this.getAccountSession(id);
        const account = db.getAccountById(id);

        if (!session.isConnected || !session.sock) {
            throw new Error(`الحساب "${account?.name || id}" غير متصل حالياً.`);
        }

        this.emit('sync_status', { accountId: id, syncing: true, message: `جاري مزامنة جهات ومجموعات ${account?.name}...` });
        let groupCount = 0;

        try {
            if (typeof session.sock.groupFetchAllParticipating === 'function') {
                const groups = await session.sock.groupFetchAllParticipating();
                const groupItems = [];
                for (const groupId in groups) {
                    const g = groups[groupId];
                    const members = g.participants?.length || 0;
                    groupItems.push({
                        jid: g.id,
                        phone: g.id,
                        name: g.subject || 'مجموعة واتساب',
                        isGroup: 1,
                        memberCount: members
                    });
                }
                // Groups that arrive without a subject get one from WhatsApp.
                for (const item of groupItems) {
                    if (item.name !== 'مجموعة واتساب') continue;
                    try {
                        item.name = (await session.sock.groupMetadata(item.jid))?.subject || item.name;
                    } catch (err) {
                        // Not a member anymore, or the phone is offline.
                    }
                }

                groupCount = db.upsertContactsBatch(id, groupItems);
            }
        } catch (err) {
            console.error(`Error syncing groups for account ${id}:`, err.message);
        }

        // Refresh profile picture as well
        if (session.sock.user?.id) {
            try {
                const pic = await session.sock.profilePictureUrl(session.sock.user.id, 'image').catch(() => '');
                if (pic) {
                    session.profilePicUrl = pic;
                    db.updateAccountInfo(id, { profile_pic_url: pic });
                }
            } catch (err) {}
        }

        this.emit('sync_status', { 
            accountId: id,
            syncing: false, 
            message: `اكتملت مزامنة جهات ومجموعات الحساب بنجاح!`,
            groupCount 
        });
        this.emit('contacts_synced', { accountId: id, count: groupCount });
        return { success: true, groupCount };
    }

    extractMessageText(msg) {
        if (!msg || !msg.message) return '';
        const m = msg.message;
        if (m.conversation) return m.conversation;
        if (m.extendedTextMessage?.text) return m.extendedTextMessage.text;
        if (m.imageMessage?.caption) return m.imageMessage.caption;
        if (m.videoMessage?.caption) return m.videoMessage.caption;
        if (m.documentMessage?.caption) return m.documentMessage.caption;
        if (m.buttonsResponseMessage?.selectedButtonId) return m.buttonsResponseMessage.selectedButtonId;
        if (m.listResponseMessage?.singleSelectReply?.selectedRowId) return m.listResponseMessage.singleSelectReply.selectedRowId;
        return '';
    }

    async triggerAutoReplyIfMatched(accountId, jid, phone, pushName, text) {
        try {
            const rules = await db.getActiveAutoRepliesForAccount(accountId);
            if (!rules || rules.length === 0) return;

            const normalizedText = text.trim().toLowerCase();

            for (const rule of rules) {
                const keywords = rule.keywords
                    .split(',')
                    .map(k => k.trim().toLowerCase())
                    .filter(k => k.length > 0);

                let matched = false;
                if (rule.match_type === 'exact') {
                    matched = keywords.some(k => normalizedText === k);
                } else {
                    matched = keywords.some(k => normalizedText.includes(k));
                }

                if (matched) {
                    const cooldownKey = `${accountId}_${jid}_${rule.id}`;
                    const now = Date.now();
                    const lastSent = this.autoReplyCooldowns.get(cooldownKey) || 0;
                    if (now - lastSent < 60000) {
                        console.log(`[AutoReply] Rule "${rule.title}" matched but suppressed by cooldown for ${phone}`);
                        continue;
                    }

                    this.autoReplyCooldowns.set(cooldownKey, now);

                    const session = this.getAccountSession(accountId);
                    if (session.sock) {
                        try {
                            session.sock.sendPresenceUpdate('composing', jid).catch(() => {});
                        } catch (_) {}
                    }

                    await new Promise(r => setTimeout(r, 1800));

                    if (session.sock) {
                        try {
                            session.sock.sendPresenceUpdate('paused', jid).catch(() => {});
                        } catch (_) {}
                    }

                    let replyContent = rule.reply_text.replace(/\{name\}|\[الاسم\]|\{الاسم\}/gi, pushName || 'عميلنا العزيز');

                    let sent = null;
                    if (rule.media_path && fs.existsSync(rule.media_path)) {
                        sent = await this.sendMediaMessage(accountId, jid, rule.media_path, replyContent);
                    } else {
                        sent = await this.sendTextMessage(accountId, jid, replyContent);
                    }

                    const botMsg = db.saveInboxMessage({
                        account_id: accountId,
                        jid: jid,
                        phone: phone,
                        sender_name: 'الرد الآلي 🤖',
                        message_text: replyContent,
                        media_path: rule.media_path || null,
                        from_me: 1,
                        timestamp: Date.now(),
                        is_read: 1,
                        wa_message_id: sent?.key?.id || null
                    });

                    this.emit('inbox_message_received', {
                        accountId: accountId,
                        message: botMsg
                    });

                    console.log(`[AutoReply] Sent rule "${rule.title}" to ${phone} for account #${accountId}`);
                    break;
                }
            }
        } catch (err) {
            console.error(`[AutoReply] Failed to process auto reply:`, err);
        }
    }

    formatPhoneToJid(phone) {
        if (!phone) return '';
        const str = phone.toString().trim();
        if (str.endsWith('@g.us') || str.endsWith('@s.whatsapp.net')) {
            return str;
        }

        let clean = str.replace(/[^0-9]/g, '');
        if (clean.startsWith('00')) {
            clean = clean.substring(2);
        }
        if (clean.startsWith('01') && clean.length === 11) {
            clean = '2' + clean;
        } else if (clean.startsWith('1') && clean.length === 10) {
            clean = '20' + clean;
        }
        return `${clean}@s.whatsapp.net`;
    }

    async sendTextMessage(accountId, toPhoneOrJid, text, options = {}) {
        const id = Number(accountId || 1);
        const session = this.getAccountSession(id);
        const account = db.getAccountById(id);

        if (!session.isConnected || !session.sock) {
            throw new Error(`الحساب "${account?.name || '#' + id}" غير متصل حالياً.`);
        }

        let jid = toPhoneOrJid ? toPhoneOrJid.toString().trim() : '';
        if (!jid) {
            throw new Error('رقم المستلم أو معرف المجموعة فارغ');
        }

        if (!jid.includes('@')) {
            jid = this.formatPhoneToJid(toPhoneOrJid);
        }

        // Fast typing simulation (400-800ms) without blocking
        if (options.simulateTyping) {
            try {
                session.sock.sendPresenceUpdate('composing', jid).catch(() => {});
                const typingDelay = Math.floor(Math.random() * 400) + 400;
                await new Promise(resolve => setTimeout(resolve, typingDelay));
                session.sock.sendPresenceUpdate('paused', jid).catch(() => {});
            } catch (err) {}
        }

        // Send with fast automatic 1-retry fallback for 100% delivery reliability
        try {
            const sent = await session.sock.sendMessage(jid, { text: text.trim() });
            return sent;
        } catch (err) {
            console.log(`[Account #${id}] First send attempt to ${jid} failed: ${err.message}. Retrying once...`);
            await new Promise(r => setTimeout(r, 1000));
            const retrySent = await session.sock.sendMessage(jid, { text: text.trim() });
            return retrySent;
        }
    }

    async sendMediaMessage(accountId, toPhoneOrJid, mediaPath, caption = '', options = {}) {
        const id = Number(accountId || 1);
        const session = this.getAccountSession(id);
        const account = db.getAccountById(id);

        if (!session.isConnected || !session.sock) {
            throw new Error(`الحساب "${account?.name || '#' + id}" غير متصل حالياً.`);
        }

        let jid = toPhoneOrJid ? toPhoneOrJid.toString().trim() : '';
        if (!jid) {
            throw new Error('رقم المستلم أو معرف المجموعة فارغ');
        }

        if (!jid.includes('@')) {
            jid = this.formatPhoneToJid(toPhoneOrJid);
        }

        if (options.simulateTyping) {
            try {
                session.sock.sendPresenceUpdate('composing', jid).catch(() => {});
                const typingDelay = Math.floor(Math.random() * 400) + 400;
                await new Promise(resolve => setTimeout(resolve, typingDelay));
                session.sock.sendPresenceUpdate('paused', jid).catch(() => {});
            } catch (err) {}
        }

        if (!fs.existsSync(mediaPath)) {
            throw new Error(`ملف الصورة غير موجود على الخادم: ${mediaPath}`);
        }

        const buffer = fs.readFileSync(mediaPath);
        const ext = path.extname(mediaPath).toLowerCase();
        let messagePayload = {};

        if (['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) {
            const uniqueBuffer = PolymorphicEngine.mutateMediaBuffer(buffer);
            messagePayload = {
                image: uniqueBuffer,
                caption: caption || ''
            };
        } else if (['.mp4', '.mov', '.avi'].includes(ext)) {
            messagePayload = {
                video: buffer,
                caption: caption || ''
            };
        } else {
            messagePayload = {
                document: buffer,
                fileName: path.basename(mediaPath),
                caption: caption || ''
            };
        }

        try {
            const sent = await session.sock.sendMessage(jid, messagePayload);
            return sent;
        } catch (err) {
            console.log(`[Account #${id}] First media send attempt to ${jid} failed: ${err.message}. Retrying once...`);
            await new Promise(r => setTimeout(r, 1200));
            const retrySent = await session.sock.sendMessage(jid, messagePayload);
            return retrySent;
        }
    }


    async logoutAccount(accountId) {
        const id = Number(accountId);
        const session = this.getAccountSession(id);
        const account = db.getAccountById(id);

        try {
            if (session.sock) {
                await session.sock.logout();
            }
        } catch (err) {
            console.log(`Error during logout for account #${id}:`, err.message);
        }

        session.isConnected = false;
        session.isConnecting = false;
        session.userInfo = null;
        session.qrCodeDataUrl = null;
        session.profilePicUrl = null;

        if (account) {
            this.clearAccountAuth(account.session_id);
            db.updateAccountInfo(id, { status: 'disconnected', phone: '', user_name: '', profile_pic_url: '' });
        }

        this.emit('account_status_update', { 
            accountId: id, 
            status: 'logged_out', 
            message: `تم تسجيل الخروج وفصل الحساب "${account?.name || id}".` 
        });
    }

    clearAccountAuth(sessionId) {
        try {
            const dir = path.join(this.baseAuthDir, `session_${sessionId}`);
            if (fs.existsSync(dir)) {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        } catch (err) {
            console.error('Error clearing auth directory:', err);
        }
    }


    disconnectAllWithoutLogout() {
        for (const [id, session] of this.sessions.entries()) {
            try {
                if (session.sock) {
                    session.sock.ev.removeAllListeners();
                    session.sock.end(undefined);
                }
            } catch (e) {}
            session.sock = null;
            session.isConnected = false;
            session.isConnecting = false;
            session.qrCodeDataUrl = null;
            db.updateAccountInfo(id, { status: 'disconnected' });
        }
    }

    async autoConnectAll() {
        const lic = licensing.getLicenseStatus();
        if (!lic.active) {
            console.log('[AutoConnect] License inactive or expired. Skipping auto-connect until activated.');
            return;
        }
        const accounts = db.getAllAccounts().slice(0, lic.maxNumbers);
        for (const account of accounts) {
            const authDir = this.getAuthDirForAccount(account.session_id);
            const hasSavedCreds = fs.existsSync(path.join(authDir, 'creds.json'));
            if (hasSavedCreds || account.status === 'connected') {
                console.log(`[AutoConnect] Resuming saved session for #${account.id} (${account.name})...`);
                this.connectAccount(account.id).catch(err => {
                    console.log(`Auto-connect note for account #${account.id} (${account.name}):`, err.message);
                });
            }
        }
    }

}

const whatsappService = new MultiAccountWhatsAppService();
module.exports = whatsappService;
