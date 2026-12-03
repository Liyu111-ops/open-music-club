const { readFrontendSource } = require('./helpers/frontendSource');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const { pathToFileURL } = require('node:url');
const { withReactHarness } = require('./helpers/reactHarness');

const projectRoot = path.resolve(__dirname, '..');

const withPlayerHarness = withReactHarness;
const frontendModule = (name) => pathToFileURL(path.join(projectRoot, 'frontend/src', name)).href;
const load = (name) => import(frontendModule(name));

const song = (id, source = 'local', overrides = {}) => ({
  key: `${source}:${id}`,
  source,
  sourceId: String(id),
  kind: 'song',
  title: `歌曲 ${id}`,
  artist: '歌手',
  album: '专辑',
  coverUrl: '/images/album-placeholder-01.svg',
  duration: '1:00',
  year: '2024',
  description: '',
  ...overrides,
});

// 生产播放器必须使用注入的假音频，测试中不创建真实 Audio。
function createFakeAudio(harness) {
  class FakeAudio extends harness.window.EventTarget {
    paused = true;
    currentTime = 0;
    duration = NaN;
    volume = 1;
    src = '';
    preload = '';
    plays = 0;
    loads = 0;
    play() {
      this.paused = false;
      this.plays++;
      this.dispatchEvent(new harness.window.Event('play'));
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.dispatchEvent(new harness.window.Event('pause'));
    }
    removeAttribute(name) {
      if (name === 'src') this.src = '';
    }
    load() {
      this.loads++;
    }
  }
  return new FakeAudio();
}

function stubPersonalLibrary(overrides = {}) {
  return {
    // 本文件只验证播放器；队列恢复保持 pending，避免改写显式注入的队列。
    queue: () => new Promise(() => {}),
    saveQueue: async () => {},
    isLiked: async () => false,
    setLiked: async () => {},
    playlists: async () => [],
    addTrack: async () => {},
    ...overrides,
  };
}

async function setupPlayer(harness, tracks = []) {
  const { MusicQueue } = await load('features/queue/model.ts');
  const { createPlayerController } = await load('features/player/player-core.ts');
  const queue = new MusicQueue();
  queue.restore(tracks);
  const audio = createFakeAudio(harness);
  let created = 0;
  const player = createPlayerController({
    queue,
    resolveUrl: async (track) => `/media/${track.source}/${track.sourceId}`,
    createAudio: () => {
      created++;
      return audio;
    },
  });
  return { queue, audio, player, created: () => created };
}

async function renderPlayer(
  harness,
  { player, queue, personalLibrary, defaultTrack, onOpenRoom, strict = false },
) {
  const { PlayerView } = await load('features/player/PlayerView.tsx');
  const view = harness.React.createRef();
  const root = harness.React.createRef();
  root.current = harness.query('#app');
  const expanded = [];
  const collection = [];
  const element = harness.React.createElement(PlayerView, {
    ref: view,
    player,
    queue,
    personalLibrary: personalLibrary || stubPersonalLibrary(),
    selectedAlbum: {
      title: '测试专辑',
      artist: '测试歌手',
      coverUrl: '/images/album-placeholder-01.svg',
      tracks: [{ title: '预览曲目', duration: '3:00' }],
    },
    defaultTrack: defaultTrack || song(99),
    onExpandedChanged: (open) => expanded.push(open),
    onOpenRoom,
    collectionChanged: () => collection.push(1),
    root,
  });
  await harness.render(
    strict ? harness.React.createElement(harness.React.StrictMode, null, element) : element,
  );
  return { view, expanded, collection };
}

describe('底部播放器与歌词画面（真实 React 组件）', () => {
  it('开发期双重挂载保留注入音频和现有队列，重启歌词请求并清理旧请求', async () => {
    const signals = [];
    await withPlayerHarness(
      async (h) => {
        const track = song(9, 'netease');
        const { player, queue, audio, created } = await setupPlayer(h, [track]);
        await player.play(track);
        try {
          await renderPlayer(h, { player, queue, strict: true });
          assert.equal(signals.length, 2, '双重挂载应取消旧生命周期并重启请求');
          assert.equal(signals[0].aborted, true);
          assert.equal(signals[1].aborted, false);
          assert.deepEqual(queue.items, [track]);
          assert.equal(player.get().track, track);
          assert.equal(audio.paused, false);
          assert.equal(audio.plays, 1, '视图重挂载不能重播音频');
          await h.unmount();
          assert.equal(signals[1].aborted, true);
          assert.equal(player.get().track, track);
          assert.equal(created(), 1);
        } finally {
          player.destroy();
        }
      },
      {
        fetch: (_url, options) => {
          signals.push(options.signal);
          return new Promise(() => {});
        },
      },
    );
  });

  it('切歌中止旧歌词请求，迟到响应不覆盖新曲，清空与卸载中止仍在途的请求', async () => {
    const requests = new Map();
    const fetcher = (url, options) =>
      new Promise((resolve) => {
        const id = new URL(url, 'http://localhost').searchParams.get('id');
        requests.set(id, { signal: options.signal, resolve });
      });
    await withPlayerHarness(
      async (h) => {
        const { player, queue, audio, created } = await setupPlayer(h);
        const { view } = await renderPlayer(h, { player, queue });
        const start = async (id) => {
          await h.React.act(async () => view.current.play(song(id, 'netease')));
          await h.until(() => requests.has(String(id)), '应发出当前曲目的歌词请求');
        };
        const finish = async (id, text) => {
          await h.React.act(async () =>
            requests.get(String(id)).resolve({
              ok: true,
              json: async () => ({ lrc: { lyric: `[00:01.00]${text}` } }),
            }),
          );
        };
        try {
          await start(1);
          await start(2);
          assert.equal(requests.get('1').signal.aborted, true);
          await finish(2, '新曲歌词');
          await finish(1, '迟到的旧歌词');
          assert.equal(h.require('[data-player-lyrics]').textContent, '新曲歌词');
          audio.currentTime = 4;
          await h.React.act(async () => audio.dispatchEvent(new h.window.Event('timeupdate')));
          assert.equal(requests.size, 2, '播放进度更新不能重复请求歌词');
          await h.React.act(async () => view.current.play(song(3, 'local')));
          assert.equal(requests.size, 2, '本地曲目不得发出网易云歌词请求');
          await start(4);
          await h.click('[data-player-queue-toggle]');
          await h.click('[data-queue-clear]');
          assert.equal(requests.get('4').signal.aborted, true);
          await finish(4, '清空后迟到的歌词');
          assert.equal(player.get().track, null);
          assert.equal(
            h.require('[data-player-lyrics]').textContent,
            '播放音乐后将在这里显示歌词。',
          );
          await start(5);
          await h.unmount();
          assert.equal(requests.get('5').signal.aborted, true);
          assert.equal(created(), 1);
        } finally {
          player.destroy();
        }
      },
      { fetch: fetcher },
    );
  });

  it('窄屏收起后归还可见入口的焦点，展开期间用户另选焦点后不再抢回', async () => {
    await withPlayerHarness(async (h) => {
      const { player, queue } = await setupPlayer(h);
      const { view } = await renderPlayer(h, { player, queue });
      try {
        h.require('[data-player-open]').parentElement.style.display = 'none';
        await h.React.act(async () => view.current.setExpanded(true));
        assert.equal(h.document.activeElement, h.require('[data-player-close]'));
        await h.React.act(async () => view.current.setExpanded(false, true));
        assert.equal(h.document.activeElement, h.require('[data-player-open-compact]'));
        const close = h.require('[data-player-close]');
        const focus = close.focus;
        close.focus = () => {};
        await h.React.act(async () => view.current.setExpanded(true));
        const other = h.document.createElement('button');
        other.textContent = '播放器外的按钮';
        h.document.body.append(other);
        other.focus();
        close.focus = focus;
        await h.wait(60);
        assert.equal(h.document.activeElement, other, '焦点重试不能覆盖用户新选择');
        await h.React.act(async () => view.current.setExpanded(false));
        await h.wait(40);
        assert.equal(h.document.activeElement, other);
      } finally {
        player.destroy();
      }
    });
  });

  it('收起期间响应式布局改变后，焦点重试改用仍可见的歌曲入口', async () => {
    await withPlayerHarness(async (h) => {
      const { player, queue } = await setupPlayer(h);
      const { view } = await renderPlayer(h, { player, queue });
      const desktop = h.require('[data-player-open]');
      const focus = desktop.focus;
      try {
        await h.React.act(async () => view.current.setExpanded(true));
        // 模拟退出过渡尚不允许桌面入口获得焦点，下一帧又切换到窄屏布局。
        desktop.focus = () => {};
        await h.React.act(async () => view.current.setExpanded(false, true));
        desktop.parentElement.style.display = 'none';
        // 测试 harness 不自动驱动帧，显式推进退出重试这一帧。
        await h.React.act(async () => {
          const frames = [...h.frames.values()];
          h.frames.clear();
          for (const frame of frames) frame(performance.now());
        });
        assert.ok(h.document.activeElement === h.require('[data-player-open-compact]'));
      } finally {
        desktop.focus = focus;
        player.destroy();
      }
    });
  });

  it('按时间解析多时间戳歌词，忽略元信息与空行', async () => {
    const { parseLyrics, currentLyricIndex } = await load('player-lyrics.ts');
    const lines = parseLyrics(
      '[ar:歌手]\n[00:01.20][00:03.50]第一句\n[00:07.00]第二句\n[00:09.00]',
    );
    assert.deepEqual(lines, [
      { time: 1.2, text: '第一句' },
      { time: 3.5, text: '第一句' },
      { time: 7, text: '第二句' },
    ]);
    assert.equal(currentLyricIndex(lines, 0), -1);
    assert.equal(currentLyricIndex(lines, 4), 1);
    assert.equal(currentLyricIndex(lines, 9), 2);
  });

  it('网易云歌词仅使用现有白名单与同源会话，本地歌曲不请求网易云', async () => {
    const { loadTrackLyrics } = await load('player-lyrics.ts');
    const calls = [];
    const fetcher = async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ lrc: { lyric: '[00:01.00]测试歌词' } }) };
    };
    assert.deepEqual(await loadTrackLyrics({ source: 'netease', sourceId: '123' }, fetcher), [
      { time: 1, text: '测试歌词' },
    ]);
    assert.equal(calls[0].url, '/api/netease/lyric?id=123');
    assert.equal(calls[0].options.credentials, 'same-origin');
    assert.deepEqual(await loadTrackLyrics({ source: 'local', sourceId: '123' }, fetcher), []);
    assert.equal(calls.length, 1);
  });

  it('没有歌词或接口失败时返回空列表，不暴露上游错误', async () => {
    const { loadTrackLyrics } = await load('player-lyrics.ts');
    assert.deepEqual(
      await loadTrackLyrics({ source: 'netease', sourceId: '1' }, async () => ({
        ok: false,
        json: async () => ({ message: '内部错误' }),
      })),
      [],
    );
    assert.deepEqual(
      await loadTrackLyrics({ source: 'netease', sourceId: '0' }, async () => {
        throw new Error('不应请求非法 ID');
      }),
      [],
    );
  });

  it('指针靠近底部或焦点进入时显示播放器，离开后自动隐藏', async () => {
    await withPlayerHarness(async (harness) => {
      const act = harness.React.act;
      const { player, queue } = await setupPlayer(harness);
      await renderPlayer(harness, { player, queue });
      try {
        const footer = harness.require('[data-global-player]');
        assert.equal(footer.classList.contains('is-visible'), false);

        await act(async () => {
          harness.document.body.dispatchEvent(
            new harness.window.MouseEvent('pointermove', {
              bubbles: true,
              clientY: harness.window.innerHeight - 5,
            }),
          );
        });
        await harness.flush();
        assert.ok(footer.classList.contains('is-visible'), '靠近视口底部应显示播放器');

        // 指针离开底部后开始 320ms 自动隐藏计时；使用真实计时，不伪造 CSS 过渡。
        await act(async () => {
          harness.document.body.dispatchEvent(
            new harness.window.MouseEvent('pointermove', {
              bubbles: true,
              clientY: 10,
            }),
          );
        });
        await harness.wait(360);
        assert.equal(footer.classList.contains('is-visible'), false);

        await act(async () => {
          const toggle = harness.require('[data-player-queue-toggle]');
          toggle.focus();
          toggle.dispatchEvent(new harness.window.FocusEvent('focusin', { bubbles: true }));
        });
        await harness.flush();
        assert.ok(footer.classList.contains('is-visible'), '焦点进入播放器应重新显示');
      } finally {
        player.destroy();
      }
    });
  });

  it('真实播放器渲染预览、单一注入 Audio，并保留播放/暂停/上下首/进度/音量/收藏行为', async () => {
    await withPlayerHarness(async (harness) => {
      const act = harness.React.act;
      const first = song(1, 'local', { title: '第一首' });
      const second = song(2, 'netease', { title: '第二首' });
      const { player, queue, audio, created } = await setupPlayer(harness, [first, second]);
      let liked = true;
      const setLikedCalls = [];
      const personalLibrary = stubPersonalLibrary({
        isLiked: async () => liked,
        setLiked: async (track, value) => {
          setLikedCalls.push([track.key, value]);
          liked = value;
        },
      });
      await player.play(first);
      const { collection } = await renderPlayer(harness, {
        player,
        queue,
        personalLibrary,
        defaultTrack: first,
      });
      try {
        assert.equal(created(), 1, '整棵播放器只能使用注入的一个 Audio');
        assert.equal(audio.preload, 'none');
        assert.equal(harness.require('[data-player-track] strong').textContent, '第一首');
        assert.match(harness.require('[data-player-track] b').textContent, /LOCAL/);
        assert.equal(harness.require('[data-queue-count]').textContent, '02');
        assert.ok(harness.require('[data-player-queue-panel]'));
        assert.ok(harness.require('[data-player-expanded]'));
        assert.ok(harness.require('[data-player-lyrics]'));
        assert.ok(harness.require('[data-player-hotspot]'));
        assert.equal(harness.require('[data-player-toggle]').getAttribute('aria-label'), '暂停');

        // 收藏按钮先读取真实状态；点击后写入一次并同步图标与 aria-pressed。
        await harness.until(
          () =>
            harness.require('[data-player-like]').disabled === false &&
            harness.require('[data-player-like]').getAttribute('aria-pressed') === 'true',
        );
        await harness.click('[data-player-like]');
        await harness.until(
          () =>
            setLikedCalls.length === 1 &&
            harness.require('[data-player-like]').getAttribute('aria-pressed') === 'false',
        );
        assert.deepEqual(setLikedCalls, [['local:1', false]]);
        assert.equal(collection.length, 1);
        assert.equal(
          harness.require('[data-player-like] [data-ui-icon="heart"]').dataset.filled,
          'false',
        );
        assert.equal(harness.require('[data-collection-feedback]').textContent, '已取消喜爱');

        // 播放/暂停、下一首、上一首都通过原控制器更新真实状态。
        await harness.click('[data-player-toggle]');
        await harness.until(() => audio.paused === true);
        assert.equal(harness.require('[data-player-toggle]').getAttribute('aria-label'), '播放');
        await harness.click('[data-player-toggle]');
        await harness.until(() => audio.paused === false);
        assert.equal(harness.require('[data-player-toggle]').getAttribute('aria-label'), '暂停');

        await harness.click('[data-player-next]');
        await harness.until(() => audio.src === '/media/netease/2');
        assert.equal(harness.require('[data-player-track] strong').textContent, '第二首');
        assert.match(harness.require('[data-player-track] b').textContent, /NETEASE/);
        await harness.click('[data-player-previous]');
        await harness.until(() => audio.src === '/media/local/1');
        assert.equal(harness.require('[data-player-track] strong').textContent, '第一首');

        // 进度条宽度来自真实元素边界；点击中点应 seek 到一半。
        const bar = harness.require('[data-player-progress-bar]');
        bar.getBoundingClientRect = () => ({
          left: 0,
          right: 200,
          width: 200,
          top: 0,
          bottom: 10,
          height: 10,
          x: 0,
          y: 0,
          toJSON() {},
        });
        audio.duration = 100;
        await act(async () => {
          audio.dispatchEvent(new harness.window.Event('loadedmetadata'));
        });
        await harness.flush();
        assert.equal(harness.require('[data-player-progress-bar]').disabled, false);
        await act(async () => {
          bar.dispatchEvent(
            new harness.window.MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              clientX: 50,
            }),
          );
        });
        await harness.flush();
        assert.equal(audio.currentTime, 25);
        assert.equal(harness.require('[data-player-progress] time').textContent, '0:25');

        // 共享 Radix 音量滑杆仍把 0..1 值交给 PlayerController 的同一个 Audio。
        const thumb = harness.require('[data-player-volume-input]');
        assert.equal(thumb.getAttribute('aria-label'), '音量');
        await act(async () => {
          thumb.dispatchEvent(
            new harness.window.KeyboardEvent('keydown', {
              key: 'ArrowRight',
              bubbles: true,
              cancelable: true,
            }),
          );
        });
        await harness.flush();
        assert.ok(
          Math.abs(audio.volume - 0.63) < 1e-9,
          `音量应由 62% 增到 63%，实际 ${audio.volume}`,
        );
        assert.equal(
          harness.require('.player-volume-slider').style.getPropertyValue('--volume-percent'),
          '63%',
        );

        // 卸载只清理视图，不销毁注入的播放器。
        await harness.unmount();
        assert.equal(audio.loads, 0);
        assert.equal(created(), 1);
        assert.equal(player.get().track.key, 'local:1');
      } finally {
        player.destroy();
      }
    });
  });

  it('展开层显示真实歌词并转义文本，减少动态效果时即时滚动，卸载中止请求', async () => {
    let lyricSignal;
    const fetcher = async (url, options = {}) => {
      if (url.startsWith('/api/netease/lyric')) {
        lyricSignal = options.signal;
        return {
          ok: true,
          json: async () => ({
            lrc: { lyric: '[00:01.00]第一句\n[00:03.50]<img onerror="alert(1)">' },
          }),
        };
      }
      throw new Error(`测试未声明网络请求：${url}`);
    };
    await withPlayerHarness(
      async (harness) => {
        const act = harness.React.act;
        const track = song(123, 'netease', {
          title: '<img src=x onerror="alert(1)">',
          artist: '<script>坏歌手</script>',
        });
        const { player, queue, audio } = await setupPlayer(harness, [track]);
        await player.play(track);
        const scrollCalls = [];
        const prototype = harness.window.HTMLElement.prototype;
        const originalScroll = prototype.scrollIntoView;
        const originalScrollTo = prototype.scrollTo;
        prototype.scrollIntoView = function () {
          assert.fail('歌词定位不能调用会滚动祖先的 scrollIntoView');
        };
        prototype.scrollTo = function (options) {
          scrollCalls.push({ element: this, options });
        };
        const { view } = await renderPlayer(harness, {
          player,
          queue,
          personalLibrary: stubPersonalLibrary(),
          defaultTrack: track,
        });
        try {
          const lyrics = harness.require('[data-player-lyrics]');
          await harness.until(
            () => lyrics.querySelectorAll('p').length === 2,
            '真实歌词请求后应渲染两行歌词',
          );
          assert.equal(lyrics.querySelectorAll('img').length, 0, '歌词文本不能被解析成 HTML');
          assert.equal(harness.require('[data-player-track] strong').textContent, track.title);
          assert.match(harness.require('[data-player-track] span').textContent, /坏歌手/);
          assert.equal(harness.document.querySelectorAll('img[onerror]').length, 0);

          Object.defineProperties(lyrics, {
            clientHeight: { configurable: true, value: 200 },
            scrollHeight: { configurable: true, value: 1000 },
          });
          lyrics.scrollTop = 120;
          lyrics.getBoundingClientRect = () => ({ top: 100 });
          lyrics.querySelectorAll('p')[0].getBoundingClientRect = () => ({ top: -500, height: 40 });
          lyrics.querySelectorAll('p')[1].getBoundingClientRect = () => ({ top: 350, height: 40 });
          await harness.click('[data-player-open]');
          const expanded = harness.require('[data-player-expanded]');
          assert.ok(expanded.classList.contains('is-open'));
          assert.equal(expanded.getAttribute('aria-hidden'), 'false');
          assert.equal(harness.document.activeElement, harness.require('[data-player-close]'));
          assert.equal(lyrics.querySelectorAll('p')[1].textContent, '<img onerror="alert(1)">');

          // 减少动态效果（harness 默认 matchMedia 命中）下当前行应瞬时居中，而不是平滑滚动。
          audio.currentTime = 4;
          await act(async () => {
            audio.dispatchEvent(new harness.window.Event('timeupdate'));
          });
          await harness.flush();
          assert.ok(lyrics.querySelectorAll('p')[1].classList.contains('is-current'));
          assert.equal(scrollCalls.at(-1).element, lyrics);
          assert.deepEqual(scrollCalls.at(-1).options, { top: 290, behavior: 'instant' });
          assert.equal(lyrics.querySelectorAll('p')[1].dataset.lyricDistance, '0');
          audio.duration = 100;
          await act(async () => audio.dispatchEvent(new harness.window.Event('loadedmetadata')));
          await harness.click('[data-player-lyrics] p:first-child button');
          assert.equal(audio.currentTime, 1, '点击歌词仍通过同一个播放器定位');
          assert.equal(scrollCalls.at(-1).options.top, 0, '容器顶部限制为零');
          lyrics.querySelectorAll('p')[1].getBoundingClientRect = () => ({ top: 5000, height: 40 });
          audio.currentTime = 4;
          await act(async () => audio.dispatchEvent(new harness.window.Event('timeupdate')));
          assert.equal(scrollCalls.at(-1).options.top, 800, '容器底部限制为自身可滚动范围');
          assert.ok(
            scrollCalls.every((call) => call.element === lyrics),
            '任何外层节点都不应收到滚动命令',
          );

          await harness.click('[data-player-close]');
          assert.equal(expanded.classList.contains('is-open'), false);
          assert.equal(expanded.getAttribute('aria-hidden'), 'true');

          // restoreFocus 为真时收起后焦点回到“展开歌词”。
          await act(async () => {
            view.current.setExpanded(true);
          });
          await harness.flush();
          await act(async () => {
            view.current.setExpanded(false, true);
          });
          await harness.flush();
          assert.equal(harness.document.activeElement, harness.require('[data-player-open]'));

          await harness.unmount();
          assert.equal(lyricSignal.aborted, true, '卸载必须中止未完成的歌词请求');
          assert.equal(audio.loads, 0);
        } finally {
          prototype.scrollIntoView = originalScroll;
          prototype.scrollTo = originalScrollTo;
          player.destroy();
        }
      },
      { fetch: fetcher },
    );
  });

  it('展开层继续使用底部上推的 shell 样式与减少动态效果规则', () => {
    const css = readFrontendSource(path.join(projectRoot, 'frontend/src/style.css'));
    assert.match(css, /\.global-player:not\(\.is-visible\)/);
    assert.match(css, /\.player-volume-slider\b/);
    assert.match(css, /\.player-volume-slider-track\s*\{[^}]*height: 2px/);
    assert.match(css, /\.player-volume-slider-range\s*\{[^}]*background: var\(--amber\)/);
    assert.match(css, /\.player-expanded\s*\{[^}]*inset: 0;/);
    assert.match(
      css,
      /\.player-expanded::before\s*\{[^}]*transform-origin: (?:center bottom|bottom center)[^}]*transform: scaleY\(0\)[^}]*transition:\s*transform (?:7|8|9)\d\dms/,
    );
    assert.match(css, /\.player-expanded\.is-open::before\s*\{[^}]*transform: scaleY\(1\)/);
    assert.match(
      css,
      /\.player-expanded-header,\s*\.player-expanded-content\s*\{[^}]*opacity: 0[^}]*transform: translateY\(/,
    );
    assert.match(
      css,
      /\.player-expanded\.is-open \.player-expanded-header,\s*\.player-expanded\.is-open \.player-expanded-content\s*\{[^}]*opacity: 1/,
    );
    assert.match(
      css,
      /\.player-expanded\.is-open ~ \.global-player\s*\{[^}]*backdrop-filter: none/,
    );
    assert.match(
      css,
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.player-expanded[^{]*\{[^}]*transition: none/,
    );
  });
});

it('展开页爱心同步底栏，更多菜单打开房间且不改变收藏或音频', async () => {
  await withPlayerHarness(async (h) => {
    const track = song(21);
    const { player, queue, audio, created } = await setupPlayer(h, [track]);
    const writes = [];
    let roomOpens = 0;
    let liked = false;
    const personalLibrary = stubPersonalLibrary({
      isLiked: async () => liked,
      setLiked: async (item, value) => {
        writes.push([item.key, value]);
        liked = value;
      },
    });
    await player.play(track);
    await renderPlayer(h, {
      player,
      queue,
      personalLibrary,
      defaultTrack: track,
      onOpenRoom: () => roomOpens++,
    });
    try {
      await h.click('[data-player-open]');
      assert.equal(h.require('[data-album-ambient]').getAttribute('data-visible'), 'true');
      await h.until(() => !h.require('[data-expanded-like]').disabled, '收藏状态读取后可操作');
      const source = audio.src;
      await h.click('[data-expanded-like]');
      await h.until(
        () => h.require('[data-expanded-like]').getAttribute('aria-pressed') === 'true',
      );
      assert.deepEqual(writes, [['local:21', true]]);
      assert.equal(h.require('[data-player-like]').getAttribute('aria-pressed'), 'true');
      const more = h.require('[data-expanded-more]');
      const options = h.require('[data-expanded-more-menu]');
      assert.equal(more.disabled, false);
      assert.equal(options.hidden, true);
      await h.click('[data-expanded-more]');
      assert.equal(more.getAttribute('aria-expanded'), 'true');
      assert.equal(options.hidden, false);
      assert.equal(roomOpens, 0);
      await h.click('[data-expanded-listening-room]');
      assert.equal(roomOpens, 1);
      assert.equal(options.hidden, true);
      assert.equal(h.document.activeElement, more);
      assert.equal(writes.length, 1);
      assert.equal(created(), 1);
      assert.equal(audio.src, source);
      assert.equal(audio.paused, false);
      await h.click('[data-player-close]');
      assert.equal(h.require('[data-album-ambient]').getAttribute('data-visible'), 'false');
    } finally {
      player.destroy();
    }
  });
});

it('切换音质共用 Audio 和进度，失败后保留原音源，默认偏好在下一首生效', async () => {
  await withPlayerHarness(async (h) => {
    const { MusicQueue } = await load('features/queue/model.ts');
    const { createPlayerController } = await load('features/player/player-core.ts');
    const audio = createFakeAudio(h);
    audio.readyState = 1;
    audio.duration = 60;
    const loadMedia = audio.load.bind(audio);
    audio.load = () => {
      loadMedia();
      audio.error = audio.src.endsWith('jymaster') ? new Error('测试音源异常') : null;
    };
    const reports = [];
    const requests = [];
    const first = song(31, 'netease');
    const second = song(32, 'netease');
    const local = song(33);
    const queue = new MusicQueue();
    queue.restore([first, second, local]);
    const options = {
      queue,
      createAudio: () => audio,
      onPlayed: (track) => reports.push(track.key),
      resolveUrl: async (track, _signal, level) => {
        requests.push([track.key, level]);
        if (track.source === 'local') return { url: '/media/local', level: null };
        return {
          url: `/media/${track.sourceId}/${level}`,
          level: level === 'hires' ? 'exhigh' : level,
        };
      },
    };
    const player = createPlayerController(options);
    try {
      await player.play(first);
      await player.toggle();
      player.seek(0.4);
      await player.setQuality('lossless');
      assert.equal(audio.src, '/media/31/lossless');
      assert.equal(player.get().currentTime, 24);
      assert.equal(player.get().paused, true);
      assert.equal(player.get().quality.actual, 'lossless');
      assert.deepEqual(reports, [first.key]);
      await player.toggle();
      await player.setQuality('jymaster');
      assert.equal(audio.src, '/media/31/lossless');
      assert.equal(player.get().currentTime, 24);
      assert.equal(player.get().paused, false);
      assert.match(player.get().quality.notice, /切换失败/);
      await player.setQuality('hires');
      assert.equal(audio.src, '/media/31/lossless');
      assert.match(player.get().quality.notice, /仍使用原音质/);
      await player.next();
      assert.deepEqual(requests.at(-1), [second.key, 'hires']);
      assert.equal(player.get().quality.actual, 'exhigh');
      assert.match(player.get().quality.notice, /网易云返回了极高/);
      await player.next();
      assert.equal(audio.src, '/media/local');
      await player.setQuality('sky');
      assert.equal(audio.src, '/media/local');
      assert.deepEqual(reports, [first.key, second.key, local.key]);
    } finally {
      player.destroy();
    }
    const reopened = createPlayerController(options);
    try {
      assert.equal(reopened.get().quality.preferred, 'sky');
    } finally {
      reopened.destroy();
    }
  });
});

it('切歌使旧取址结果失效，一起听中的音质偏好在下一首生效且不广播换档', async () => {
  await withPlayerHarness(async (h) => {
    const { MusicQueue } = await load('features/queue/model.ts');
    const { createPlayerController } = await load('features/player/player-core.ts');
    const first = song(51, 'netease');
    const second = song(52, 'netease');
    const audio = createFakeAudio(h);
    let late;
    const messages = [];
    const queue = new MusicQueue();
    queue.restore([first, second]);
    const player = createPlayerController({
      queue,
      createAudio: () => audio,
      resolveUrl: (track, signal, level) => {
        if (track === first && level === 'lossless') {
          return new Promise((resolve) => {
            late = { resolve, signal };
          });
        }
        return Promise.resolve({ url: `/media/${track.sourceId}/${level}`, level });
      },
    });
    try {
      await player.play(first);
      const choosing = player.setQuality('lossless');
      await player.next();
      assert.equal(late.signal.aborted, true);
      late.resolve({ url: '/media/51/lossless', level: 'lossless' });
      await choosing;
      assert.equal(audio.src, '/media/52/lossless');
      player.enterRoom({ role: 'host', queue, onPlayback: (state) => messages.push(state) });
      await player.setQuality('exhigh');
      assert.equal(audio.src, '/media/52/lossless');
      assert.deepEqual(messages, []);
      await player.previous();
      assert.equal(audio.src, '/media/51/exhigh');
      assert.equal(messages.length, 1);
    } finally {
      player.destroy();
    }
  });
});

it('完整视图控制共享音频、时间及音量，队列独立开关且返回正确焦点', async () => {
  await withPlayerHarness(async (h) => {
    const first = song(41),
      second = song(42, 'netease');
    const { player, queue, audio, created } = await setupPlayer(h, [first, second]);
    await player.play(first);
    await renderPlayer(h, { player, queue, defaultTrack: first });
    try {
      await h.click('[data-player-open]');
      const footer = h.require('[data-global-player]');
      assert.equal(footer.getAttribute('aria-hidden'), 'true');
      assert.ok(footer.hasAttribute('inert'), '隐藏底栏不能再进入键盘操作顺序');
      assert.equal(h.query('[data-expanded-queue]'), null, '不再渲染常驻第三栏');
      await h.click('[data-expanded-toggle]');
      assert.equal(audio.paused, true);
      await h.click('[data-expanded-toggle]');
      assert.equal(audio.paused, false);
      audio.duration = 100;
      await h.React.act(async () => audio.dispatchEvent(new h.window.Event('loadedmetadata')));
      await h.input('[data-expanded-progress]', '250');
      assert.equal(audio.currentTime, 25);
      assert.equal(h.require('[data-expanded-current]').textContent, '0:25');
      assert.equal(h.require('[data-expanded-remaining]').textContent, '−1:15');
      const thumb = h.require('.expanded-player-volume [role="slider"]');
      await h.React.act(async () =>
        thumb.dispatchEvent(
          new h.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
        ),
      );
      assert.ok(Math.abs(audio.volume - 0.61) < 1e-9);
      assert.equal(h.require('[data-player-volume-input]').getAttribute('aria-valuenow'), '61');
      await h.click('[data-expanded-next]');
      await h.until(() => player.get().track.key === second.key);
      await h.click('[data-expanded-previous]');
      await h.until(() => player.get().track.key === first.key);
      await h.click('[data-expanded-queue-toggle]');
      const panel = h.require('[data-player-queue-panel]');
      assert.equal(panel.hidden, false);
      assert.ok(panel.classList.contains('is-immersive'));
      assert.equal(h.document.activeElement, h.require('[data-queue-close]'));
      await h.React.act(async () =>
        panel.dispatchEvent(
          new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        ),
      );
      assert.equal(panel.hidden, true);
      assert.ok(h.require('[data-player-expanded]').classList.contains('is-open'));
      assert.equal(h.document.activeElement, h.require('[data-expanded-queue-toggle]'));
      await h.click('[data-expanded-queue-toggle]');
      await h.click('[data-player-close]');
      assert.equal(panel.hidden, true);
      assert.equal(footer.getAttribute('aria-hidden'), 'false');
      assert.equal(footer.hasAttribute('inert'), false);
      assert.equal(h.document.activeElement, h.require('[data-player-open]'));
      assert.equal(audio.paused, false);
      assert.equal(created(), 1);
      assert.equal(audio.loads, 0);
    } finally {
      player.destroy();
    }
  });
});
