const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const db = require('./database');
const licensing = require('./licensing');
const whatsappService = require('./whatsapp');
const PolymorphicEngine = require('./polymorphicEngine');

class SchedulerService {
    constructor() {
        this.io = null;
        this.activeCampaignJobs = new Map();
        this.isProcessingLoop = false;
    }

    setSocketIO(io) {
        this.io = io;
    }

    emit(event, data) {
        if (this.io) {
            this.io.emit(event, data);
        }
    }

    start() {
        console.log('Campaign scheduler started. Checking for pending campaigns every 10 seconds...');
        cron.schedule('*/10 * * * * *', () => {
            this.checkPendingCampaigns();
        });
    }

    async checkPendingCampaigns() {
        if (this.isProcessingLoop) return;
        if (!licensing.getLicenseStatus().active) return;
        this.isProcessingLoop = true;

        try {
            const now = new Date().toISOString();
            const pendingCampaigns = db.db.prepare(`
                SELECT * FROM campaigns 
                WHERE status = 'pending' AND scheduled_at <= ?
                ORDER BY scheduled_at ASC
            `).all(now);

            for (const campaign of pendingCampaigns) {
                const id = Number(campaign.id);
                if (!this.activeCampaignJobs.has(id)) {
                    this.runCampaign(id).catch(err => {
                        console.error(`Error running campaign ${id}:`, err);
                    });
                }
            }

            // Crash recovery: a campaign left in 'running' without a live job was
            // interrupted (app closed, power loss, crash). Resume it once its
            // account is back online; runCampaign continues from sent+failed.
            const interrupted = db.db.prepare(`
                SELECT id, account_id, title FROM campaigns WHERE status = 'running'
            `).all();

            for (const campaign of interrupted) {
                const id = Number(campaign.id);
                if (this.activeCampaignJobs.has(id)) continue;

                const accountStatus = whatsappService.getStatus(Number(campaign.account_id) || 1);
                if (!accountStatus || !accountStatus.isConnected) continue;

                console.log(`[Recovery] Campaign #${id} "${campaign.title}" was interrupted. Resuming from last saved position...`);
                this.emit('campaign_status_changed', {
                    campaignId: id,
                    status: 'running',
                    message: 'تم استئناف الحملة تلقائياً بعد إعادة تشغيل البرنامج.'
                });
                this.runCampaign(id).catch(err => {
                    console.error(`[Recovery] Could not resume campaign ${id}:`, err.message);
                });
            }
        } catch (err) {
            console.error('Error in campaign scheduler loop:', err);
        } finally {
            this.isProcessingLoop = false;
        }
    }

    pauseCampaign(rawCampaignId) {
        const id = Number(rawCampaignId);
        const job = this.activeCampaignJobs.get(id);
        if (job) {
            job.isPaused = true;
            if (typeof job.interruptWait === 'function') {
                job.interruptWait('paused');
            }
        }
        db.updateCampaignStatus(id, 'paused');
        this.emit('campaign_status_changed', { campaignId: id, status: 'paused' });
        console.log(`Campaign #${id} paused.`);
    }

    resumeCampaign(rawCampaignId) {
        const id = Number(rawCampaignId);
        const job = this.activeCampaignJobs.get(id);
        if (job) {
            job.isPaused = false;
            if (typeof job.resolvePause === 'function') {
                job.resolvePause();
                job.resolvePause = null;
            }
        } else {
            this.runCampaign(id).catch(err => {
                console.error(`Error resuming campaign ${id}:`, err);
            });
        }
        db.updateCampaignStatus(id, 'running');
        this.emit('campaign_status_changed', { campaignId: id, status: 'running' });
        console.log(`Campaign #${id} resumed.`);
    }

    cancelCampaign(rawCampaignId) {
        const id = Number(rawCampaignId);
        const job = this.activeCampaignJobs.get(id);
        if (job) {
            job.isCancelled = true;
            if (typeof job.interruptWait === 'function') {
                job.interruptWait('cancelled');
            }
            if (typeof job.resolvePause === 'function') {
                job.resolvePause();
                job.resolvePause = null;
            }
        }
        db.updateCampaignStatus(id, 'cancelled');
        this.activeCampaignJobs.delete(id);
        this.emit('campaign_status_changed', { campaignId: id, status: 'cancelled' });
        console.log(`Campaign #${id} IMMEDIATELY CANCELLED.`);
    }

    async sleepInterruptible(campaignId, ms) {
        const id = Number(campaignId);
        const job = this.activeCampaignJobs.get(id);
        if (!job || job.isCancelled) return false;

        const row = db.db.prepare('SELECT status FROM campaigns WHERE id = ?').get(id);
        if (!row || row.status === 'cancelled') {
            if (job) job.isCancelled = true;
            return false;
        }

        return new Promise((resolve) => {
            let timer = null;
            job.interruptWait = (reason) => {
                if (timer) clearTimeout(timer);
                job.interruptWait = null;
                resolve(false);
            };

            timer = setTimeout(() => {
                job.interruptWait = null;
                resolve(true);
            }, ms);
        });
    }

    getTargetContacts(campaign) {
        let contacts = [];
        const accountId = Number(campaign.account_id || 1);

        if (campaign.target_type === 'saved_only') {
            contacts = db.db.prepare("SELECT * FROM contacts WHERE account_id = ? AND is_group = 0 AND name != phone AND name != '' AND jid NOT LIKE '%newsletter%'").all(accountId);
        } else if (campaign.target_type === 'all') {
            contacts = db.db.prepare("SELECT * FROM contacts WHERE account_id = ? AND is_group = 0 AND jid NOT LIKE '%newsletter%'").all(accountId);
        } else if (campaign.target_type === 'groups') {
            contacts = db.db.prepare('SELECT * FROM contacts WHERE account_id = ? AND is_group = 1').all(accountId);
        } else if (campaign.target_type === 'tag') {
            contacts = db.db.prepare('SELECT * FROM contacts WHERE account_id = ? AND is_group = 0 AND tag = ?').all(accountId, campaign.target_tag);
        } else if (campaign.target_type === 'selected' || campaign.target_type === 'selected_groups') {
            try {
                const ids = Array.isArray(campaign.target_contact_ids) 
                    ? campaign.target_contact_ids 
                    : JSON.parse(campaign.target_contact_ids || '[]');
                if (Array.isArray(ids) && ids.length > 0) {
                    const placeholders = ids.map(() => '?').join(',');
                    // Strictly isolate to this account only
                    contacts = db.db.prepare(`SELECT * FROM contacts WHERE id IN (${placeholders}) AND account_id = ?`).all(...ids, accountId);
                }
            } catch (err) {
                console.error('Error parsing target contact ids:', err);
            }
        }

        // 1. Filter out contacts who have already received messages (if option enabled)
        if (campaign.exclude_already_messaged == 1) {
            contacts = contacts.filter(c => (Number(c.messages_sent_count) || 0) === 0);
        }

        // 2. Apply quantity or percentage limit
        if (campaign.limit_type === 'count' && Number(campaign.limit_value) > 0) {
            contacts = contacts.slice(0, Number(campaign.limit_value));
        } else if (campaign.limit_type === 'percent' && Number(campaign.limit_value) > 0) {
            const pct = Math.min(100, Math.max(1, Number(campaign.limit_value)));
            const targetCount = Math.ceil(contacts.length * (pct / 100));
            contacts = contacts.slice(0, targetCount);
        }

        return contacts;
    }

    // Dynamic Spintax Parser: {option1|option2}
    parseSpintax(text) {
        if (!text) return '';
        const spintaxRegex = /\{([^{}]+)\}/g;
        let result = text;
        let match;

        while ((match = spintaxRegex.exec(result)) !== null) {
            const fullMatch = match[0];
            const content = match[1];
            if (content.includes('|')) {
                const options = content.split('|');
                const chosen = options[Math.floor(Math.random() * options.length)].trim();
                result = result.replace(fullMatch, chosen);
                spintaxRegex.lastIndex = 0;
            }
        }
        return result;
    }

    formatPersonalizedMessage(rawText, contact, autoSpin = 1) {
        if (!rawText) return '';

        // If autoSpin is active, invoke the full message variation engine.
        if (autoSpin) {
            return PolymorphicEngine.transform(rawText, contact, {
                fullPolymorphism: true,
                mutateSynonyms: true,
                mutateBullets: true
            });
        }

        return PolymorphicEngine.transform(rawText, contact, {
            fullPolymorphism: false,
            mutateSynonyms: false,
            mutateBullets: false
        });
    }

    getRandomDelay(minSec, maxSec) {
        const min = Math.max(minSec !== undefined ? Number(minSec) : 4, 3) * 1000;
        const max = Math.max(maxSec !== undefined ? Number(maxSec) : 8, min / 1000) * 1000;
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }

    async runCampaign(rawCampaignId) {
        const campaignId = Number(rawCampaignId);
        const campaign = db.getCampaignById(campaignId);
        if (!campaign) return;

        if (campaign.status === 'completed' || campaign.status === 'cancelled') {
            console.log(`Campaign #${campaignId} is already ${campaign.status}.`);
            return;
        }

        const accountId = Number(campaign.account_id || 1);
        const accountSession = whatsappService.getAccountSession(accountId);
        const account = db.getAccountById(accountId);

        if (!accountSession || !accountSession.isConnected) {
            console.log(`Campaign #${campaignId} paused: Account "${account?.name || accountId}" not connected.`);
            db.updateCampaignStatus(campaignId, 'paused');
            this.emit('campaign_status_changed', { 
                campaignId, 
                status: 'paused', 
                reason: `الرقم المخصص للحملة (${account?.name || accountId}) غير متصل حالياً.` 
            });
            return;
        }

        let jobState = this.activeCampaignJobs.get(campaignId);
        if (!jobState) {
            jobState = { isCancelled: false, isPaused: false, interruptWait: null, resolvePause: null };
            this.activeCampaignJobs.set(campaignId, jobState);
        } else {
            jobState.isCancelled = false;
            jobState.isPaused = false;
        }

        const checkCancellation = () => {
            if (jobState.isCancelled) return true;
            const current = db.db.prepare('SELECT status FROM campaigns WHERE id = ?').get(campaignId);
            if (!current || current.status === 'cancelled') {
                jobState.isCancelled = true;
                return true;
            }
            return false;
        };

        const contacts = this.getTargetContacts(campaign);
        const totalTargets = contacts.length;

        db.updateCampaignStatus(campaignId, 'running', {
            sent_count: campaign.sent_count || 0,
            failed_count: campaign.failed_count || 0
        });
        db.db.prepare('UPDATE campaigns SET total_targets = ? WHERE id = ?').run(totalTargets, campaignId);

        let sentCount = campaign.sent_count || 0;
        let failedCount = campaign.failed_count || 0;
        let startIndex = sentCount + failedCount;

        this.emit('campaign_status_changed', { 
            campaignId, 
            status: 'running', 
            totalTargets,
            title: campaign.title,
            accountName: account?.name || 'الرئيسي'
        });

        let messagesToSend = [];
        if (campaign.sequence_id) {
            const seq = db.getSequenceWithMessages(campaign.sequence_id);
            if (seq && seq.messages.length > 0) {
                messagesToSend = seq.messages.map(m => ({
                    ...m,
                    media_path: m.media_path || campaign.media_path || null
                }));
            }
        } else if (campaign.single_message) {
            messagesToSend = [{ id: 0, order_index: 1, content: campaign.single_message, media_path: campaign.media_path || null }];
        }

        if (messagesToSend.length === 0) {
            console.error(`Campaign ${campaignId} has no messages configured.`);
            db.updateCampaignStatus(campaignId, 'completed');
            this.activeCampaignJobs.delete(campaignId);
            return;
        }

        console.log(`Starting campaign #${campaignId} "${campaign.title}" via Account "${account?.name}" (${totalTargets} recipients, starting at index ${startIndex}).`);
        let batchCounter = 0;
        const batchSize = campaign.batch_size || 20;
        const restMinutes = campaign.rest_minutes || 2;

        for (let i = startIndex; i < contacts.length; i++) {
            if (checkCancellation()) {
                console.log(`Campaign #${campaignId} cancelled before contact index ${i}. Halting.`);
                this.activeCampaignJobs.delete(campaignId);
                return;
            }

            if (!licensing.getLicenseStatus().active) {
                console.warn(`[License Guard] License expired mid-campaign #${campaignId}. Pausing.`);
                this.pauseCampaign(campaignId);
                this.emit('license_status_changed', licensing.getLicenseStatus());
                return;
            }

            // Auto-pause protection: Check if account is still connected before processing next contact
            const currentAccStatus = whatsappService.getStatus(accountId);
            if (!currentAccStatus.isConnected) {
                console.warn(`[Auto-Pause Protection] Account #${accountId} is disconnected. Automatically pausing campaign #${campaignId} to protect remaining targets.`);
                this.pauseCampaign(campaignId);
                this.emit('campaign_status_changed', { 
                    campaignId, 
                    status: 'paused', 
                    message: `تم إيقاف الحملة مؤقتاً تلقائياً لحماية أرقامك لأن الرقم "${account?.name || accountId}" أصبح غير متصل بالواتساب.` 
                });
            }

            while (jobState.isPaused) {
                console.log(`Campaign #${campaignId} is paused. Waiting for resume...`);
                await new Promise(resolve => {
                    jobState.resolvePause = resolve;
                    setTimeout(resolve, 2000);
                });
                if (checkCancellation()) {
                    console.log(`Campaign #${campaignId} cancelled during pause. Halting.`);
                    this.activeCampaignJobs.delete(campaignId);
                    return;
                }
            }

            const contact = contacts[i];

            for (const msgItem of messagesToSend) {
                if (checkCancellation()) {
                    console.log(`Campaign #${campaignId} cancelled before sending message. Halting.`);
                    this.activeCampaignJobs.delete(campaignId);
                    return;
                }

                const personalizedText = this.formatPersonalizedMessage(
                    msgItem.content, 
                    contact, 
                    campaign.auto_spin
                );

                const recipientTarget = contact.is_group ? contact.jid : contact.phone;
                const mediaPath = msgItem.media_path || campaign.media_path || null;
                const hasMedia = mediaPath && fs.existsSync(mediaPath);

                try {
                    if (hasMedia) {
                        await whatsappService.sendMediaMessage(accountId, recipientTarget, mediaPath, personalizedText, {
                            simulateTyping: true
                        });
                    } else {
                        await whatsappService.sendTextMessage(accountId, recipientTarget, personalizedText, {
                            simulateTyping: true
                        });
                    }

                    sentCount++;
                    db.logMessageSend(
                        accountId,
                        campaignId, 
                        contact.id, 
                        contact.name || recipientTarget, 
                        recipientTarget, 
                        personalizedText, 
                        'sent',
                        null,
                        hasMedia ? mediaPath : null
                    );

                    this.emit('message_sent', {
                        accountId,
                        accountName: account?.name || `حساب #${accountId}`,
                        campaignId,
                        contactId: contact.id,
                        contactName: contact.name,
                        phone: recipientTarget,
                        status: 'sent',
                        hasMedia: Boolean(hasMedia),
                        time: new Date().toLocaleTimeString('ar-EG')
                    });

                } catch (sendErr) {
                    failedCount++;
                    console.error(`Failed to send to ${recipientTarget} via Account ${accountId}:`, sendErr.message);

                    db.logMessageSend(
                        accountId,
                        campaignId, 
                        contact.id, 
                        contact.name || recipientTarget, 
                        recipientTarget, 
                        personalizedText, 
                        'failed', 
                        sendErr.message,
                        hasMedia ? mediaPath : null
                    );

                    this.emit('message_sent', {
                        accountId,
                        accountName: account?.name || `حساب #${accountId}`,
                        campaignId,
                        contactId: contact.id,
                        contactName: contact.name,
                        phone: recipientTarget,
                        status: 'failed',
                        error: sendErr.message,
                        hasMedia: Boolean(hasMedia),
                        time: new Date().toLocaleTimeString('ar-EG')
                    });

                    // Auto-Pause Protection: If failure is caused by disconnection, halt immediately!
                    const isDisconn = sendErr.message?.includes('غير متصل') || !whatsappService.getStatus(accountId).isConnected;
                    if (isDisconn) {
                        console.warn(`[Auto-Pause Protection] Account #${accountId} disconnected during send. Automatically pausing campaign #${campaignId} immediately.`);
                        this.pauseCampaign(campaignId);
                        this.emit('campaign_status_changed', { 
                            campaignId, 
                            status: 'paused', 
                            message: `تم إيقاف الحملة مؤقتاً تلقائياً لحماية أرقامك لأن الرقم "${account?.name || accountId}" أصبح غير متصل بالواتساب.` 
                        });
                        break;
                    }
                }

                if (checkCancellation()) {
                    console.log(`Campaign #${campaignId} cancelled during message send. Halting immediately.`);
                    this.activeCampaignJobs.delete(campaignId);
                    return;
                }

                db.updateCampaignStatus(campaignId, 'running', {
                    sent_count: sentCount,
                    failed_count: failedCount
                });

                this.emit('campaign_progress', {
                    campaignId,
                    title: campaign.title,
                    accountName: account?.name || 'الرئيسي',
                    currentSender: account?.name || `حساب #${accountId}`,
                    current: i + 1,
                    total: totalTargets,
                    sentCount,
                    failedCount,
                    percent: totalTargets > 0 ? Math.round(((i + 1) / totalTargets) * 100) : 100
                });
            }

            if (checkCancellation()) {
                console.log(`Campaign #${campaignId} cancelled after message send. Halting.`);
                this.activeCampaignJobs.delete(campaignId);
                return;
            }

            batchCounter++;

            // Rest Period Check
            if (batchSize > 0 && batchCounter >= batchSize && i < contacts.length - 1) {
                batchCounter = 0;
                console.log(`Anti-Ban Rest: Campaign #${campaignId} resting for ${restMinutes} minutes...`);
                db.updateCampaignStatus(campaignId, 'resting');
                this.emit('campaign_status_changed', { 
                    campaignId, 
                    status: 'resting', 
                    restMinutes,
                    title: campaign.title,
                    accountName: account?.name || 'الرئيسي'
                });

                const totalRestSeconds = restMinutes * 60;
                for (let s = totalRestSeconds; s > 0; s--) {
                    if (checkCancellation()) {
                        console.log(`Campaign #${campaignId} cancelled during rest countdown. Halting.`);
                        this.activeCampaignJobs.delete(campaignId);
                        return;
                    }
                    while (jobState.isPaused) {
                        await new Promise(r => {
                            jobState.resolvePause = r;
                            setTimeout(r, 1000);
                        });
                        if (checkCancellation()) {
                            this.activeCampaignJobs.delete(campaignId);
                            return;
                        }
                    }
                    if (s % 5 === 0 || s <= 10) {
                        this.emit('campaign_resting_countdown', { 
                            campaignId, 
                            remainingSeconds: s,
                            remainingMinutes: Math.ceil(s / 60)
                        });
                    }
                    const ok = await this.sleepInterruptible(campaignId, 1000);
                    if (!ok && checkCancellation()) {
                        this.activeCampaignJobs.delete(campaignId);
                        return;
                    }
                }

                if (!checkCancellation()) {
                    db.updateCampaignStatus(campaignId, 'running');
                    this.emit('campaign_status_changed', { 
                        campaignId, 
                        status: 'running',
                        title: campaign.title,
                        accountName: account?.name || 'الرئيسي'
                    });
                }
            } else if (i < contacts.length - 1) {
                const delayMs = this.getRandomDelay(campaign.min_delay_sec, campaign.max_delay_sec);
                this.emit('campaign_delay', { 
                    campaignId, 
                    seconds: Math.round(delayMs / 1000), 
                    nextContactIndex: i + 2 
                });
                const ok = await this.sleepInterruptible(campaignId, delayMs);
                if (!ok && checkCancellation()) {
                    this.activeCampaignJobs.delete(campaignId);
                    return;
                }
            }
        }

        if (!checkCancellation()) {
            db.updateCampaignStatus(campaignId, 'completed', {
                sent_count: sentCount,
                failed_count: failedCount
            });
            this.activeCampaignJobs.delete(campaignId);
            this.emit('campaign_status_changed', { 
                campaignId, 
                status: 'completed', 
                sentCount, 
                failedCount,
                title: campaign.title,
                accountName: account?.name || 'الرئيسي'
            });
            console.log(`Campaign #${campaignId} finished completely. Sent: ${sentCount}, Failed: ${failedCount}`);
        }
    }
}

const schedulerService = new SchedulerService();
module.exports = schedulerService;
