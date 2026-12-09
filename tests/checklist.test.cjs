// Run with Node 24+: npm install --no-save --no-package-lock jsdom@29.1.1 && node --test
// The Firebase stub uses disposable in-memory data and makes no network requests.
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const html = readFileSync(new URL('../index.html', `file://${__filename}`), 'utf8');
const app = readFileSync(new URL('../app.js', `file://${__filename}`), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const copy = value => structuredClone(value ?? null);
const snap = value => ({ val: () => copy(value) });

function fixture(t) {
    const data = {
        tasks: {
            a: { id: 'a', text: 'Pack books', completed: false, categoryId: 'home', responsibility: 'Begge', timestamp: 1 },
            b: { id: 'b', text: 'Wash mugs', completed: false, categoryId: '', responsibility: 'Begge', timestamp: 2 }
        },
        categories: { home: { id: 'home', name: 'Home', stored: false } }
    };
    const at = parts => parts.reduce((node, key) => node?.[key], data);
    let rejectNext = false;
    function write(fn) {
        if (rejectNext) {
            rejectNext = false;
            throw new Error('Test write rejected');
        }
        fn();
    }
    function ref(path = '') {
        const parts = path.split('/').filter(Boolean);
        const key = parts.at(-1);
        const parent = () => at(parts.slice(0, -1));
        return {
            on(event, callback) {
                if (path === '.info/connected') queueMicrotask(() => callback(snap(true)));
            },
            async once(event, callback) {
                const snapshot = snap(at(parts));
                callback?.(snapshot);
                return snapshot;
            },
            async set(value) { write(() => { parent()[key] = copy(value); }); },
            async update(fields) { write(() => { Object.assign(at(parts), copy(fields)); }); },
            async remove() { write(() => { delete parent()[key]; }); }
        };
    }
    async function open() {
        const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://checklist.test.invalid/' });
        const { window } = dom;
        window.console.error = () => {};
        window.firebase = { initializeApp() {}, database: () => ({ ref }) };
        window.eval(app);
        t.after(() => window.close());
        await tick();
        const query = selector => window.document.querySelector(selector);
        const task = (selector, id = 'a') => query(`#taskList [data-id="${id}"] ${selector}`);
        const change = (element, value) => {
            if (element.type === 'checkbox') element.checked = value;
            else element.value = value;
            element.dispatchEvent(new window.Event('change', { bubbles: true }));
        };
        const edit = (element, value) => {
            element.textContent = value;
            element.dispatchEvent(new window.Event('blur'));
        };
        return { window, query, task, change, edit };
    }
    return { open, data, denyNextWrite() { rejectNext = true; } };
}

test('editing different fields in stale tabs preserves each edit', async t => {
    const { open, data } = fixture(t);
    const first = await open(), stale = await open();
    first.change(first.task('input'), true);
    await tick();
    assert.equal(first.query('.progress-text').textContent, '50%');
    assert.equal(stale.task('input').checked, false);
    stale.change(stale.task('.responsibility-select'), 'Sofie');
    await tick();
    stale.change(stale.task('.category-select'), '');
    await tick();
    first.edit(first.task('.task-text'), 'Pack all books');
    await tick();
    assert.deepEqual(
        [data.tasks.a.completed, data.tasks.a.responsibility, data.tasks.a.categoryId, data.tasks.a.text],
        [true, 'Sofie', '', 'Pack all books']
    );
});

test('a rejected completion resets the checkbox, progress and style and shows an error', async t => {
    const { open, data, denyNextWrite } = fixture(t);
    const tab = await open();
    const checkbox = tab.task('input');
    denyNextWrite();
    tab.change(checkbox, true);
    await tick();
    assert.equal(checkbox.checked, false);
    assert.equal(checkbox.disabled, false);
    assert.equal(checkbox.closest('li').classList.contains('completed'), false);
    assert.equal(tab.query('.progress-text').textContent, '0%');
    assert.match(tab.query('#errorMessages').textContent, /Kunne ikke lagre/);
    assert.equal(data.tasks.a.completed, false);
    tab.change(checkbox, true);
    await tick();
    assert.equal(data.tasks.a.completed, true);
    assert.equal(tab.query('.progress-text').textContent, '50%');
});

test('blank and failed inline edits restore the saved text', async t => {
    const { open, data, denyNextWrite } = fixture(t);
    const tab = await open();
    const span = tab.task('.task-text');
    tab.edit(span, '  ');
    await tick();
    assert.equal(span.textContent, 'Pack books');
    denyNextWrite();
    tab.edit(span, 'Pack notebooks');
    await tick();
    assert.equal(span.textContent, 'Pack books');
    assert.equal(data.tasks.a.text, 'Pack books');
    assert.equal(span.contentEditable, 'true');
});

test('create, rename, and delete tasks and hide and restore categories', async t => {
    const { open, data } = fixture(t);
    const tab = await open();
    tab.query('#taskInput').value = 'Test task';
    tab.query('#taskForm').dispatchEvent(new tab.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    const created = Object.values(data.tasks).find(task => task.text === 'Test task');
    assert.ok(created);
    tab.edit(tab.task('.task-text', created.id), 'Renamed task');
    await tick();
    assert.equal(data.tasks[created.id].text, 'Renamed task');
    tab.task('.delete', created.id).click();
    await tick();
    assert.equal(data.tasks[created.id], undefined);
    tab.query('.category-pill').click();
    await tick();
    assert.equal(tab.task('.task-text'), null);
    tab.query('.category-pill').click();
    await tick();
    assert.ok(tab.task('.task-text'));
});

