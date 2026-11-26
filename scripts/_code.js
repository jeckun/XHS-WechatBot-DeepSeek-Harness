(function(){
  const tas = Array.from(document.querySelectorAll('textarea')).map(t => {
    const r = t.getBoundingClientRect();
    return {hidden: t.getAttribute('aria-hidden'), w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), ph: (t.placeholder||'').slice(0,20)};
  });
  const modal = document.querySelector('.xhs-ai-note-import-modal');
  const mr = modal ? modal.getBoundingClientRect() : null;
  return {url: location.href, textareas: tas, modal: modal ? {w: Math.round(mr.width), h: Math.round(mr.height), cls: modal.className.slice(0,60)} : null};
})()
