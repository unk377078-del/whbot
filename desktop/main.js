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

// One stable per-user folder for the database, sessions and uploads, no matter
// whether the app runs from source or from the installed build.
app.setPath('userData', path.join(app.getPath('appData'), 'WHBotPro'));

let mainWindow = null;
let serverProcess = null;
let serverPort = 0;
let logFile = '';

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
