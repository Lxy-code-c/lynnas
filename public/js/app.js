import { api, setUnauthorizedHandler } from './api.js';
import { mountDesktop, requireLogin } from './desktop.js';
import { esc, icon, toast } from './ui.js';

const THEME_KEY = 'lynnas-theme';

function resolveTheme() {
  const choice = localStorage.getItem(THEME_KEY) || 'auto';
  if (choice === 'auto') return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return choice;
}

function applyTheme() {
  const resolved = resolveTheme();
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#070d17' : '#eef2f7');
}

applyTheme();

const loginRoot = document.getElementById('login-root');
const bootEl = document.getElementById('boot');

function showLogin(deviceName = 'LynNAS 家庭存储', message = '') {
  bootEl?.remove();
  requireLogin();
  loginRoot.innerHTML = `
    <div class="login-screen">
      <form class="login-card" autocomplete="on">
        <div class="login-brand">
          <span class="login-logo">${icon('cloud', 24)}</span>
          <div>
            <h1>${esc(deviceName)}</h1>
            <p>LynNAS · 家庭云存储系统</p>
          </div>
        </div>
        <div class="field">
          <label for="account">账号</label>
          <input class="input" id="account" name="account" type="text" autocomplete="username" value="admin@nas.local" required />
        </div>
        <div class="field">
          <label for="password">密码</label>
          <input class="input" id="password" name="password" type="password" autocomplete="current-password" required />
        </div>
        <div class="login-error" data-error>${esc(message)}</div>
        <button type="submit" class="btn btn-primary btn-block">进入系统</button>
        <div class="login-foot">
          <span>默认密码见 README，登录后请到设置里修改</span>
          <button type="button" class="link-btn" data-theme-toggle>切换主题</button>
        </div>
      </form>
    </div>`;

  const form = loginRoot.querySelector('form');
  const errorSlot = loginRoot.querySelector('[data-error]');
  const button = form.querySelector('button[type="submit"]');

  loginRoot.querySelector('[data-theme-toggle]').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, next);
    applyTheme();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorSlot.textContent = '';
    button.disabled = true;
    button.textContent = '正在验证…';
    try {
      const data = await api.post('/api/auth/login', {
        email: form.account.value.trim(),
        password: form.password.value,
      });
      loginRoot.innerHTML = '';
      mountDesktop({ user: data.user, device: { name: deviceName } });
    } catch (error) {
      errorSlot.textContent = error.message;
      form.password.select();
    } finally {
      button.disabled = false;
      button.textContent = '进入系统';
    }
  });

  setTimeout(() => {
    loginRoot.querySelector('#account')?.focus();
    loginRoot.querySelector('#account')?.select();
  }, 60);
}

async function boot() {
  try {
    const data = await api.get('/api/auth/me');
    const deviceName = data.device?.device_name || 'LynNAS 家庭存储';
    if (data.user) {
      bootEl?.remove();
      mountDesktop({ user: data.user, device: { name: deviceName } });
    } else {
      showLogin(deviceName);
    }
  } catch {
    showLogin('LynNAS 家庭存储', '服务暂时连不上，确认后端已经启动');
  }
}

setUnauthorizedHandler(() => {
  toast('登录已失效，请重新登录', 'info');
  showLogin();
});

boot();
