import test from 'node:test';
import assert from 'node:assert/strict';
import { compileQuery, keywordKey } from './query.js';
import { search } from './youtube.js';

test('plain searches stay intact and distinct from explicit operators', () => {
  for (const q of ['rock and roll','dental (clinic)','fitness|exercise','ANDY ORANGE','"cats AND dogs"']) {
    assert.deepEqual(compileQuery(q), { q });
  }
  assert.notEqual(keywordKey('rock and roll'), keywordKey('Rock AND Roll'));
  assert.equal(keywordKey('SEO OR GEO'), keywordKey('seo OR geo'));
});

test('AND binds before OR and parentheses override precedence', () => {
  const a = compileQuery('SEO OR GEO AND startups');
  const b = compileQuery('(SEO OR GEO) AND startups');
  assert.equal(b.q, 'seo|geo startups');
  const video = {snippet:{title:'SEO'}};
  assert.ok(a.matches(video));
  assert.ok(!b.matches(video));
  video.snippet.tags = ['Startups'];
  assert.ok(b.matches(video));
  assert.ok(!b.matches({snippet:{title:'geography startups'}}));
});

test('matches quoted phrases, Unicode, hashtags and punctuation across fields', () => {
  const query = compileQuery('("weight loss" OR GLP-1) AND clinics');
  for (const title of ['#GLP-1', 'Weight  Loss']) {
    assert.ok(query.matches({snippet:{title, description:'For clinics'}}));
  }
  assert.ok(!query.matches({snippet:{title:'Weight and loss clinics'}}));
  assert.ok(compileQuery('C++ AND भारत').matches({snippet:{title:'C++ भारत'}}));
  assert.ok(!compileQuery('AI AND ads').matches({snippet:{title:'Email ads'}}));
});

test('invalid expressions fail before the API call', () => {
  for (const text of ['AI OR', 'AND ai', 'a OR OR b', '(a AND b', 'a OR b)', 'a OR "b', 'a OR ()']) {
    assert.throws(() => compileQuery(text), {status:400});
  }
});

test('only matching videos and their channels survive, including on later pages', async t => {
  const videos = ['SEO', 'GEO', 'Other'].map((title,i) => ({
    id:'v'+i, snippet:{title, channelId:'c'+i, tags:['AI']}
  }));
  const calls = [];
  t.mock.method(globalThis,'fetch', async url => {
    const method = url.pathname.split('/').pop();
    calls.push(method);
    if (method === 'search') {
      assert.equal(url.searchParams.get('q'), 'ai seo|geo');
      assert.equal(url.searchParams.get('pageToken'), 'second');
    }
    const items = {
      search: videos.map(v => ({id:{videoId:v.id},snippet:v.snippet})),
      videos, channels: videos.map(v => ({id:v.snippet.channelId, snippet:{}}))
    }[method];
    return Response.json({items, nextPageToken:'third'});
  });
  const result = await search({keyword:'AI AND (SEO OR GEO)', date:'2026-10-01',token:'second'}, 'test');
  assert.deepEqual(calls,['search','videos','channels']);
  assert.equal(result.checked,3);
  assert.equal(result.next,'third');
  assert.deepEqual(result.videos.map(v=>v.id),['v0','v1']);
  assert.deepEqual(result.channels.map(c=>c.id),['c0','c1']);
});
