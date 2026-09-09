// Browser layout and interaction checks for the actual webview assets. Requires Playwright.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true, channel: process.env.IDEA2GO_TEST_BROWSER || 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const state = { root: '/tmp/project', model: { currentStage: 'idea', revision: 1, stages: [{ id: 'idea', artifact: 'docs/IDEA.md', state: 'draft', ids: ['EXP-001'], prefix: 'EXP', exists: true }], blockers: { idea: [] }, errors: [], edges: [], gaps: [] },
      chat: Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'agent' : 'user', text: `Message ${i}: EXP-001\nA detailed response about the project.` })),
      selection: 'EXP-001', busy: false, remoteBusy: false, trusted: true, connection: 'connected', threadId: 'thread-123', requests: [], plan: [], draft: 'Saved draft', trust: { status: 'ready', message: 'Проект и хуки Idea2Go доверены' } };
    async function load(kind, saved = {}) {
      await page.goto('about:blank');
      await page.setContent('<div id="app"></div>');
      await page.addStyleTag({ content: ':root { --vscode-foreground:#ddd; --vscode-font-family:Arial; --vscode-descriptionForeground:#aaa; --vscode-input-background:#252526; --vscode-input-foreground:#ddd; --vscode-button-background:#0078d4; --vscode-button-foreground:white; --vscode-button-secondaryBackground:#353535; --vscode-panel-border:#444; } body { background:#1e1e1e; }' });
      await page.addStyleTag({ path: path.join(__dirname, '../media/common.css') });
      await page.addStyleTag({ path: path.join(__dirname, `../media/${kind}.css`) });
      await page.evaluate(saved => { window.posted = []; window.saved = saved; window.acquireVsCodeApi = () => ({ getState: () => window.saved, setState: value => { window.saved = value; }, postMessage: value => window.posted.push(value) }); }, saved);
      await page.addScriptTag({ path: path.join(__dirname, `../media/${kind}.js`) });
      await update();
    }
    async function update() {
      await page.evaluate(state => window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state } })), state);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    async function pinned() {
      for (const selector of ['#ask', '[data-command="stop"]']) {
        const box = await page.locator(selector).boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= page.viewportSize().height, `${selector} stays inside Panel`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight), false);
    }
    await load('chat'); await pinned();
    assert.equal(await page.locator('#chat-stage').innerText(), 'Stage: idea');
    assert.equal(await page.locator('#ask').inputValue(), 'Saved draft');
    const initialHeight = (await page.locator('#ask').boundingBox()).height;
    const lineHeight = await page.locator('#ask').evaluate(el => parseFloat(getComputedStyle(el).lineHeight));
    assert.ok(initialHeight >= lineHeight * 4, 'composer shows at least four lines in a full-height Panel');
    const userMessage = page.locator('.msg.user').last(), agentMessage = page.locator('.msg.agent').last();
    assert.equal(await userMessage.locator('.speaker span').last().innerText(), 'You');
    assert.equal(await agentMessage.locator('.speaker span').last().innerText(), 'Codex');
    assert.ok((await userMessage.boundingBox()).x > (await agentMessage.boundingBox()).x, 'user and Codex messages have distinct alignment');
    assert.notEqual(await userMessage.locator('.body').evaluate(el => getComputedStyle(el).backgroundColor), await agentMessage.locator('.body').evaluate(el => getComputedStyle(el).backgroundColor));
    await agentMessage.locator('[data-open="EXP-001"]').click();
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'open' && m.id === 'EXP-001'));
    await page.screenshot({ path: '/private/tmp/idea2go-chat-dialogue.png' });
    const multiline = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}: a detailed project request`).join('\n');
    await page.locator('#ask').fill(multiline);
    assert.ok((await page.locator('#ask').boundingBox()).height > initialHeight, 'composer grows with a multiline draft');
    assert.ok(await page.locator('#ask').evaluate(el => el.scrollHeight > el.clientHeight), 'long drafts scroll inside the composer');
    await update(); await pinned();
    assert.equal(await page.locator('#ask').inputValue(), multiline, 'stream updates preserve a multiline draft');
    await page.setViewportSize({ width: 280, height: 180 }); await pinned();
    assert.ok(await page.locator('#chat-stage').isVisible(), 'the active stage remains visible in a compact Panel');
    assert.ok((await page.locator('#ask').boundingBox()).height >= lineHeight * 2, 'compact Panel still shows multiple lines');
    await page.setViewportSize({ width: 960, height: 640 });
    await page.locator('#ask').fill('Short draft');
    assert.equal((await page.locator('#ask').boundingBox()).height, initialHeight, 'composer shrinks after clearing a long draft');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'focusInput' } })));
    assert.equal(await page.locator('#ask').evaluate(el => el === document.activeElement), true);
    await page.locator('#ask').fill('New draft'); await update();
    assert.equal(await page.locator('#ask').inputValue(), 'New draft', 'stream updates must not overwrite typing with stale draft state');
    await page.locator('#ask').press('Shift+Enter');
    assert.equal((await page.evaluate(() => window.posted)).some(m => m.type === 'ask'), false);
    await page.locator('#ask').press('Enter');
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'ask' && m.text.startsWith('New draft')));
    assert.equal((await page.locator('#ask').boundingBox()).height, initialHeight, 'sending resets the composer height');
    await page.setViewportSize({ width: 960, height: 260 });
    state.busy = true; state.draft = ''; state.requests = [{ id: 1, method: 'item/commandExecution/requestApproval', params: { reason: 'Run validation', command: 'bun validate', availableDecisions: ['accept', 'decline'] } }];
    await update(); await pinned();
    await page.locator('[data-decision="accept"]').click();
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'answer' && m.id === 1 && m.decision === 'accept'));
    state.requests = [{ id: 2, method: 'item/tool/requestUserInput', params: { questions: [{ id: 'scope', question: 'Which scope?', options: [{ label: 'Local', description: 'Workspace only' }] }] } }];
    await update(); await page.locator('[data-option="0"]').click(); await update();
    assert.equal(await page.locator('#answer-0-0').inputValue(), 'Local');
    await page.getByText('Send answers', { exact: true }).click();
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'answer' && m.answers?.scope === 'Local'));
    await page.locator('[data-command="stop"]').click();
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'stop'));
    await page.setViewportSize({ width: 280, height: 180 }); await pinned();
    state.busy = false; state.requests = []; state.trust = { status: 'error', message: 'Ошибка записи конфигурации. Повторите настройку.' }; await update();
    await page.getByText('Повторить настройку', { exact: true }).click();
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'retryTrustSetup'));
    state.trusted = false; await update();
    await page.getByText('Manage Workspace Trust', { exact: true }).click();
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'manageTrust'));
    await page.setViewportSize({ width: 960, height: 260 }); state.trusted = true; state.trust = { status: 'ready', message: 'Проект и хуки Idea2Go доверены' }; await update();
    await page.screenshot({ path: '/private/tmp/idea2go-chat-panel.png' });
    // Recreate the webview using its persisted draft, as on hide/restore or reload.
    const saved = await page.evaluate(() => window.saved); state.draft = null; await load('chat', saved);
    assert.equal(await page.locator('#ask').inputValue(), saved.draft);
    state.model.currentStage = 'requirements'; state.model.stages[0].state = 'approved';
    state.model.stages.push({ id: 'requirements', artifact: 'docs/REQUIREMENTS.md', state: 'draft', prefix: 'REQ', ids: [], exists: false });
    await update();
    assert.equal(await page.locator('#chat-stage').innerText(), 'Stage: requirements');
    await load('sidebar', { draft: 'Old sidebar draft' });
    assert.equal(await page.locator('#ask, #chat, #requests').count(), 0);
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'migrateDraft' && m.text === 'Old sidebar draft'));
    await page.getByText('Open Idea2Go Chat', { exact: true }).click();
    assert.ok((await page.evaluate(() => window.posted)).some(m => m.type === 'openChat'));
    assert.deepEqual(errors, []);
    console.log('IDEA2GO_UI_SMOKE_PASSED: distinct dialogue, growing multiline composer, compact Panel, persistent composer/Stop, drafts, focus, streaming, approvals, questions, trust retry, Restricted Mode, sidebar separation.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
