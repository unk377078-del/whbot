/**
 * Desktop launcher.
 *
 * Starts the WHBot server as a hidden child process on a free loopback port,
 * waits until it answers, then shows the dashboard in its own window instead
 * of a browser tab. Closing the window stops the server with it.
 */
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const { spawn } = require('child_process');
const net = require('net');
const http = require('http');
const path = require('path');
const fs = require('fs');

const APP_ROOT = path.join(__dirname, '..');
const SERVER_ENTRY = path.join(APP_ROOT, 'src', 'server.js');
const WINDOW_TITLE = 'WHBot Pro';
const UPDATE_CHECK_INTERVAL = 6 * 60 * 60 * 1000;

// One stable per-user folder for the database, sessions and uploads, no matter
// whether the app runs from source or from the installed build.
app.setPath('userData', path.join(app.getPath('appData'), 'WHBotPro'));

let mainWindow = null;
let serverProcess = null;
let serverPort = 0;
let logFile = '';
let updateTimer = null;
let updatePromptOpen = false;
let installingUpdate = false;

function pickFreePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.unref();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const port = probe.address().port;
            probe.close(() => resolve(port));
        });
    });
}

function startServer(port, dataDir) {
    const logDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    logFile = path.join(logDir, 'server.log');
    const logFd = fs.openSync(logFile, 'a');

    // The Electron binary doubles as a plain Node runtime, so the server runs
    // exactly as it does from source without requiring Node on the machine.
    serverProcess = spawn(process.execPath, [SERVER_ENTRY], {
        cwd: APP_ROOT,
        windowsHide: true,
        stdio: ['ignore', logFd, logFd],
        env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            PORT: String(port),
            HOST: '127.0.0.1',
            WHBOT_DATA_DIR: dataDir
        }
    });

    serverProcess.on('exit', (code) => {
        if (!app.isQuitting && code) {
            dialog.showErrorBox(
                'تعذر تشغيل الخادم الداخلي',
                `توقف الخادم بالكود ${code}.\nراجع ملف السجل:\n${logFile}`
            );
        }
        serverProcess = null;
    });
}

function waitForServer(port, timeoutMs = 90000) {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        const attempt = () => {
            const request = http.get({ host: '127.0.0.1', port, path: '/api/license/status', timeout: 2000 }, (res) => {
                res.resume();
                resolve();
            });
            request.on('timeout', () => request.destroy());
            request.on('error', () => {
                if (Date.now() > deadline) {
                    reject(new Error('لم يستجب الخادم الداخلي في الوقت المتوقع.'));
                } else {
                    setTimeout(attempt, 400);
                }
            });
        };
        attempt();
    });
}

function stopServer() {
    if (!serverProcess) return;
    const pid = serverProcess.pid;
    serverProcess = null;
    try {
        if (process.platform === 'win32') {
            spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true });
        } else {
            process.kill(pid, 'SIGTERM');
        }
    } catch (err) {
        // already gone
    }
}

// The program files live in a read-only install folder, so the database and
// WhatsApp sessions live in the per-user app folder instead. On the very first
// run an existing <project>/data (running from source) is copied over so the
// already linked numbers keep working.
function showSplash() {
    const splash = new BrowserWindow({
        width: 420,
        height: 200,
        frame: false,
        resizable: false,
        backgroundColor: '#1f1e1a',
        show: true
    });
    splash.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
        <body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;background:#1f1e1a;color:#f2ede1;font-family:'Segoe UI',sans-serif">
            <div style="font-size:22px;font-weight:600">WHBot <span style="color:#6fb392">Pro</span></div>
            <div style="font-size:14px;color:#9c9585">جارٍ تجهيز البيانات وبدء التشغيل...</div>
        </body>`));
    return splash;
}

async function ensureDataDir() {
    const target = path.join(app.getPath('userData'), 'data');
    const seeded = path.join(APP_ROOT, 'data');
    const hasTarget = fs.existsSync(path.join(target, 'whbot.sqlite'));
    const hasSeed = fs.existsSync(path.join(seeded, 'whbot.sqlite'));

    if (!hasTarget && hasSeed) {
        fs.mkdirSync(target, { recursive: true });
        await fs.promises.cp(seeded, target, {
            recursive: true,
            force: false,
            errorOnExist: false,
            filter: (source) => path.basename(source) !== 'backups'
        });
    }
    fs.mkdirSync(target, { recursive: true });
    return target;
}

function createWindow(url) {
    mainWindow = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 1024,
        minHeight: 700,
        show: false,
        backgroundColor: '#f4f1e9',
        title: WINDOW_TITLE,
        autoHideMenuBar: true,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            spellcheck: false
        }
    });

    mainWindow.setMenuBarVisibility(false);
    mainWindow.once('ready-to-show', () => mainWindow.show());
    mainWindow.on('closed', () => { mainWindow = null; });
    mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
        shell.openExternal(target);
        return { action: 'deny' };
    });

    mainWindow.loadURL(url);
}

// ================= AUTOMATIC UPDATES =================
function fetchUpdateStatus(port) {
    return new Promise((resolve, reject) => {
        const request = http.get(
            { host: '127.0.0.1', port, path: '/api/app/update', timeout: 15000 },
            (res) => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => { body += chunk; });
                res.on('end', () => {
                    try {
                        const payload = JSON.parse(body);
                        resolve(payload && payload.success ? payload.update : null);
                    } catch (err) {
                        reject(err);
                    }
                });
            }
        );
        request.on('timeout', () => request.destroy(new Error('انتهت مهلة فحص التحديثات.')));
        request.on('error', reject);
    });
}

function downloadFile(url, destination, redirects = 0) {
    return new Promise((resolve, reject) => {
        if (redirects > 5) return reject(new Error('روابط التنزيل كثيرة التحويل.'));
        const client = url.startsWith('http:') ? require('http') : require('https');
        const request = client.get(url, {
            headers: { 'User-Agent': 'WHBot-Pro' },
            timeout: 60000
        }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                downloadFile(new URL(res.headers.location, url).toString(), destination, redirects + 1)
                    .then(resolve, reject);
                return;
            }
            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`تعذر تنزيل التحديث (${res.statusCode}).`));
                return;
            }
            const file = fs.createWriteStream(destination);
            res.pipe(file);
            file.on('finish', () => file.close(() => resolve(destination)));
            file.on('error', reject);
        });
        request.on('timeout', () => request.destroy(new Error('انتهت مهلة تنزيل التحديث.')));
        request.on('error', reject);
    });
}

async function applyUpdate(update) {
    const target = path.join(app.getPath('temp'), `WHBotPro-${update.latest || 'update'}.exe`);
    try {
        await downloadFile(update.downloadUrl, target);
    } catch (err) {
        dialog.showErrorBox('تعذر تنزيل التحديث', `${err.message}\n\nيمكنك تنزيله يدوياً من:\n${update.url}`);
        return;
    }

    installingUpdate = true;
    dialog.showMessageBox({
        type: 'info',
        buttons: ['متابعة'],
        title: 'تثبيت التحديث',
        message: `تم تنزيل الإصدار v${update.latest}.`,
        detail: 'سيتوقف البرنامج الآن لإكمال التثبيت، ثم يمكنك فتحه من جديد بأحدث نسخة.'
    }).finally(() => {
        try {
            spawn(target, ['/S'], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
        } catch (err) {
            shell.openExternal(update.url);
        }
        app.isQuitting = true;
        stopServer();
        app.quit();
    });
}

async function checkForUpdates(showResult) {
    if (!serverPort || installingUpdate) return;
    try {
        const update = await fetchUpdateStatus(serverPort);
        if (!update) return;

        if (!update.updateAvailable) {
            if (showResult) {
                dialog.showMessageBox({
                    type: 'info',
                    buttons: ['حسناً'],
                    title: 'التحديثات',
                    message: `أنت على أحدث إصدار (v${update.current}).`,
                    detail: update.status === 'no_release'
                        ? 'لم يُنشر أي إصدار على GitHub بعد.'
                        : `آخر إصدار متاح: v${update.latest || update.current}.`
                });
            }
            return;
        }

        if (updatePromptOpen) return;
        updatePromptOpen = true;
        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'info',
            buttons: ['تحديث الآن', 'لاحقاً'],
            defaultId: 0,
            cancelId: 1,
            title: 'تحديث جديد متاح',
            message: `يتوفر إصدار جديد من WHBot Pro (v${update.latest}).`,
            detail: `نسختك الحالية v${update.current}. سيتم تنزيل المثبّت وتشغيله تلقائياً، ثم يغلق البرنامج لإكمال التحديث.`
        });
        updatePromptOpen = false;

        if (response !== 0) return;
        if (!update.downloadUrl) {
            shell.openExternal(update.url);
            return;
        }
        await applyUpdate(update);
    } catch (err) {
        console.error('[Update]', err.message);
        if (showResult) {
            dialog.showErrorBox('تعذر التحقق من التحديثات', err.message);
        }
    }
}

function scheduleUpdateChecks() {
    setTimeout(() => checkForUpdates(false), 8000);
    if (updateTimer) clearInterval(updateTimer);
    updateTimer = setInterval(() => checkForUpdates(false), UPDATE_CHECK_INTERVAL);
}

async function boot() {
    Menu.setApplicationMenu(null);

    const splash = showSplash();
    const dataDir = await ensureDataDir();

    try {
        serverPort = await pickFreePort();
        startServer(serverPort, dataDir);
        await waitForServer(serverPort);
        console.log(`[Desktop] Server ready on http://127.0.0.1:${serverPort} (data: ${dataDir})`);
        createWindow(`http://127.0.0.1:${serverPort}/`);
        if (!splash.isDestroyed()) splash.destroy();
        scheduleUpdateChecks();
    } catch (err) {
        if (!splash.isDestroyed()) splash.destroy();
        dialog.showErrorBox(
            'تعذر فتح البرنامج',
            `${err.message}${logFile ? `\n\nالسجل: ${logFile}` : ''}`
        );
        stopServer();
        app.quit();
    }
}

app.isQuitting = false;

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });

    app.whenReady().then(boot);

    app.on('window-all-closed', () => {
        app.isQuitting = true;
        stopServer();
        app.quit();
    });

    app.on('before-quit', () => {
        app.isQuitting = true;
        stopServer();
    });
}
