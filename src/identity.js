// Hosts carry the route. Only a model identifier can select a model family.
(() => {
  'use strict';
  const families = [
    [/^deepseek(?:$|[-_.])/i,'deepseek','DeepSeek','DeepSeek 鲸鱼娘'],
    [/^kimi(?:$|[-_.])/i,'kimi','Kimi','Kimi 月亮音乐小女仆'],
    [/^minimax(?:$|[-_.])/i,'minimax','MiniMax','MiniMax 小导演'],
    [/^(?:gpt|chatgpt|o[134])(?:$|[-_.])/i,'gpt','GPT','GPT 白龙'],
    [/^gemini(?:$|[-_.])/i,'gemini','Gemini','Gemini 娘'],
  ];
  function identify(run) {
    const id = run?.modelId || run?.requestedModel || '';
    const source = !id ? '模型待确认' : !run.modelId || run.modelSource === 'requested'
      ? '请求模型' : run.modelSource === 'reported' ? '实际模型' : '记录模型';
    const short = id.split('/').at(-1) || id;
    const family = families.find(([pattern]) => pattern.test(short));
    const [, art, name, character] = family || [null, 'unknown', id ? short : '模型待确认', ''];
    const changed = run?.requestedModel && run.modelId && run.requestedModel.split('/').at(-1).toLowerCase() !== short.toLowerCase();
    const detail = id ? source + ' · ' + id + (changed ? '（请求 ' + run.requestedModel + '）' : '') : source;
    return {art, name, character, detail, source};
  }
  function participant(host, run, runs) {
    const receiving = run && host === run.to;
    const record = receiving ? run : run?.parentId && runs.find(p => p.id === run.parentId && p.to === host);
    const info = identify(record);
    if (record?.modelId || record?.requestedModel) return info;
    // A mascot for a host with no model evidence is explicitly labelled as artwork.
    if (host === 'zcode' && run) return info;
    const mascot = identify({modelId: {codex:'gpt',gemini:'gemini',zcode:'deepseek'}[host]});
    return {...mascot, name:mascot.name + (run ? ' 形象' : ''), source:'形象',detail:run ? '模型待确认' : '待机角色'};
  }
  const api = {identify, participant};
  if (typeof module !== 'undefined') module.exports = api;
  else window.trioIdentity = api;
})();
