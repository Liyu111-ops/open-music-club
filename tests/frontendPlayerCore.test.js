const assert = require('node:assert/strict');
const { it } = require('node:test');
const song = (id, source = 'local') => ({
  key: `${source}:${id}`,
  kind: 'song',
  source,
  sourceId: String(id),
  title: String(id),
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
class FakeAudio extends EventTarget {
  paused = true;
  currentTime = 0;
  duration = NaN;
  volume = 1;
  src = '';
  preload = '';
  readyState = 0;
  plays = 0;
  loads = 0;
  play() {
    this.paused = false;
    this.plays++;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
  removeAttribute(name) {
    if (name === 'src') this.src = '';
  }
  getAttribute(name) {
    return name === 'src' ? this.src : null;
  }
  load() {
    this.loads++;
  }
}

it('成员跟播复用单一音频、忽略个人播放动作，离房停播并取消迟到取址', async () => {
  const pending = deferred();
  const played = [];
  const { player, queue, audio, created } = await setup(
    (track) => (track.sourceId === '3' ? pending.promise : Promise.resolve(`/${track.sourceId}`)),
    (track) => played.push(track.key),
  );
  const personal = song(1);
  queue.add(personal);
  await player.play(personal);
  audio.readyState = 1;
  audio.duration = 50;
  player.enterRoom({ role: 'member' });
  assert.equal(audio.paused, true);
  await player.applyRoomPlayback(song(2), false, () => 12);
  assert.equal(audio.currentTime, 12);
  assert.equal(audio.paused, true);
  await player.applyRoomPlayback(song(2), true, () => 15);
  await player.play(personal);
  await player.toggle();
  player.seek(0);
  player.clear();
  audio.dispatchEvent(new Event('ended'));
  assert.equal(audio.currentTime, 15);
  assert.equal(player.get().track.sourceId, '2');
  assert.deepEqual(played, ['local:1']);
  assert.equal(created(), 1);
  const late = player.applyRoomPlayback(song(3), true, () => 22);
  player.leaveRoom();
  pending.resolve('/3');
  await late;
  assert.equal(audio.src, '');
  assert.equal(audio.paused, true);
  assert.equal(player.get().track, personal);
  assert.deepEqual(queue.items, [personal]);
  player.destroy();
});

it('房主沿用正在播放的曲目，自动下一首只使用房间队列并继续记录', async () => {
  const played = [];
  const updates = [];
  const { player, queue, audio } = await setup(undefined, (track) => played.push(track.key));
  const personal = song(1);
  const roomNext = song(3, 'netease');
  queue.restore([personal, song(2)]);
  await player.play(personal);
  audio.currentTime = 9;
  const RoomQueue = queue.constructor;
  const roomQueue = new RoomQueue();
  roomQueue.restore([personal, roomNext]);
  player.enterRoom({ role: 'host', queue: roomQueue, onPlayback: (state) => updates.push(state) });
  assert.equal(player.get().currentTime, 9);
  assert.equal(audio.paused, false);
  await player.next();
  assert.equal(updates.at(-1).track, roomNext);
  assert.deepEqual(played, ['local:1', 'netease:3']);
  assert.equal(queue.next(personal.key).sourceId, '2');
  player.leaveRoom();
  assert.equal(audio.paused, true);
  player.destroy();
});

it('房间音源发生错误后重试会重新加载同一首歌', async () => {
  let requests = 0;
  const { player, audio } = await setup(async () => `/source-${++requests}`);
  const track = song(5);
  audio.readyState = 1;
  audio.duration = 42;
  player.enterRoom({ role: 'member' });
  await player.applyRoomPlayback(track, false, () => 3);
  audio.error = { code: 2 };
  audio.load = () => {
    audio.error = null;
  };
  await player.applyRoomPlayback(track, false, () => 8);
  assert.equal(audio.src, '/source-2');
  assert.equal(audio.currentTime, 8);
  player.destroy();
});
async function setup(resolveUrl = async (track) => `/${track.source}/${track.sourceId}`, onPlayed) {
  const { createPlayerController } = await import('../frontend/src/features/player/player-core.ts');
  const { MusicQueue } = await import('../frontend/src/features/queue/model.ts');
  const audio = new FakeAudio(),
    queue = new MusicQueue();
  let created = 0;
  const player = createPlayerController({
    queue,
    resolveUrl,
    onPlayed,
    createAudio: () => {
      created++;
      return audio;
    },
  });
  return { player, queue, audio, created: () => created };
}
it('恢复只选中曲目，点击播放时才取址并从零开始；迟到的恢复也不能覆盖用户操作', async () => {
  const lookup = deferred();
  const played = [];
  const { player, audio } = await setup(
    () => lookup.promise,
    (track) => played.push(track.key),
  );
  const track = song(4);
  player.restoreTrack(track);
  assert.equal(player.get().track, track);
  assert.equal(player.get().restored, true);
  assert.equal(player.get().paused, true);
  assert.equal(player.get().currentTime, 0);
  assert.ok(Number.isNaN(player.get().duration));
  assert.equal(audio.src, '');
  assert.equal(audio.plays, 0);
  assert.deepEqual(played, []);
  const start = player.toggle();
  player.restoreTrack(song(8));
  lookup.resolve('/track-4');
  await start;
  assert.equal(player.get().track, track);
  assert.equal(player.get().restored, false);
  assert.equal(audio.src, '/track-4');
  assert.equal(audio.plays, 1);
  assert.deepEqual(played, ['local:4']);
  player.clear();
  player.restoreTrack(song(8));
  assert.equal(player.get().track, null);
  player.destroy();
});
it('跨来源播放共用一个音频实例，音量、进度、暂停及上下曲目兼容', async () => {
  const { player, queue, audio, created } = await setup();
  queue.restore([song(1), song(1, 'netease')]);
  assert.equal(audio.preload, 'none');
  assert.equal(audio.volume, 0.62);
  await player.play(queue.items[0]);
  await player.next();
  assert.equal(audio.src, '/netease/1');
  assert.equal(created(), 1);
  await player.previous();
  assert.equal(player.get().track.key, 'local:1');
  await player.toggle();
  assert.equal(player.get().paused, true);
  await player.toggle();
  assert.equal(player.get().paused, false);
  player.setVolume(0.3);
  assert.equal(player.get().volume, 0.3);
  player.seek(0.5);
  assert.equal(audio.currentTime, 0);
  audio.duration = 100;
  audio.dispatchEvent(new Event('loadedmetadata'));
  player.seek(0.5);
  assert.equal(audio.currentTime, 50);
  assert.equal(player.get().currentTime, 50);
  audio.dispatchEvent(new Event('ended'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(player.get().track.key, 'netease:1');
  player.destroy();
  player.destroy();
  assert.equal(audio.loads, 1);
});
it('较慢的旧播放地址即使忽略取消信号也不会覆盖当前曲目', async () => {
  const old = deferred(),
    signals = [];
  const { player, audio } = await setup((track, signal) => {
    signals.push(signal);
    return track.sourceId === '1' ? old.promise : Promise.resolve('/new');
  });
  const pending = player.play(song(1));
  await player.play(song(2));
  old.resolve('/old');
  await pending;
  assert.equal(signals[0].aborted, true);
  assert.equal(audio.src, '/new');
  assert.equal(audio.plays, 1);
  player.destroy();
});
it('清空和销毁取消异步播放、移除监听；订阅可以独立取消', async () => {
  const pending = deferred();
  const { player, audio } = await setup(() => pending.promise);
  let notified = 0;
  const off = player.subscribe(() => notified++);
  player.setVolume(0.4);
  off();
  const count = notified;
  const playing = player.play(song(1));
  player.clear();
  player.destroy();
  pending.resolve('/late');
  await playing;
  audio.dispatchEvent(new Event('timeupdate'));
  assert.equal(audio.plays, 0);
  assert.equal(audio.src, '');
  assert.equal(notified, count);
  await player.play(song(2));
  assert.equal(audio.plays, 0);
});
it('音频错误保持原安全提示，上游失败不覆盖上一首', async () => {
  let fail = false;
  const { player, audio } = await setup(async () => {
    if (fail) throw new Error('歌曲暂不可播放');
    return '/ok';
  });
  await player.play(song(1));
  fail = true;
  await assert.rejects(player.play(song(2)), /暂不可播放/);
  assert.equal(player.get().track.key, 'local:1');
  audio.dispatchEvent(new Event('error'));
  assert.equal(player.get().error, '音频加载失败，请重新选择歌曲。');
  player.destroy();
});

it('足迹只在真正开播后通知，暂停恢复不重复记录；通知失败不影响播放', async () => {
  const reports = [];
  const { player, audio } = await setup(undefined, (track) => {
    reports.push(track.key);
    return Promise.reject(new Error('足迹服务不可用'));
  });
  await player.play(song(1));
  await player.toggle();
  await player.toggle();
  assert.deepEqual(reports, ['local:1']);
  assert.equal(player.get().paused, false);
  assert.equal(player.get().error, null);
  const resumeAudio = audio.play.bind(audio);
  audio.play = async () => {
    throw new Error('播放被拒绝');
  };
  await assert.rejects(player.play(song(2)), /播放被拒绝/);
  assert.deepEqual(reports, ['local:1']);
  audio.play = resumeAudio;
  await player.toggle();
  assert.deepEqual(reports, ['local:1', 'local:2']);
  player.destroy();
});

it('迟到的开播承诺不能为已切换或销毁的歌曲记录足迹', async () => {
  const reports = [],
    first = deferred(),
    last = deferred();
  const { player, audio } = await setup(undefined, (track) => {
    reports.push(track.key);
  });
  const original = audio.play.bind(audio);
  audio.play = () => (audio.src.endsWith('/1') ? first.promise : original());
  const pending = player.play(song(1));
  await new Promise((resolve) => setImmediate(resolve));
  await player.play(song(2));
  first.resolve();
  await pending;
  assert.deepEqual(reports, ['local:2']);
  audio.play = () => last.promise;
  const destroyed = player.play(song(3));
  await new Promise((resolve) => setImmediate(resolve));
  player.destroy();
  last.resolve();
  await destroyed;
  assert.deepEqual(reports, ['local:2']);
});

it('恢复音频上下文期间清空，不会重新启动已清空的歌曲', async () => {
  const saved = globalThis.AudioContext;
  const resumed = deferred();
  let resume = async () => {};
  const context = {
    state: 'suspended',
    destination: {},
    createAnalyser: () => ({ disconnect() {} }),
    createMediaElementSource: () => ({ connect() {}, disconnect() {} }),
    resume: () => resume(),
    close: async () => {},
  };
  globalThis.AudioContext = class {
    constructor() {
      return context;
    }
  };
  try {
    const { player, audio } = await setup();
    await player.play(song(1));
    await player.toggle();
    resume = () => resumed.promise;
    const pending = player.toggle();
    player.clear();
    resumed.resolve();
    await pending;
    assert.equal(audio.plays, 1);
    assert.equal(audio.src, '');
    assert.equal(audio.paused, true);
    player.destroy();
  } finally {
    if (saved) globalThis.AudioContext = saved;
    else delete globalThis.AudioContext;
  }
});
