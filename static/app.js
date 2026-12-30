(function () {
  var form = document.getElementById('search');
  var input = document.getElementById('q');
  var go = document.getElementById('go');
  var sug = document.getElementById('sug');
  var stageEl = document.getElementById('stage');
  var stage = {
    ph: document.getElementById('placeholder'),
    load: document.getElementById('loading'),
    err: document.getElementById('error'),
    rpt: document.getElementById('rpt')
  };
  var loadText = document.getElementById('loading-text');
  var copyButton = document.getElementById('copy-link');
  var recentBox = document.getElementById('recent');
  var recentItems = document.getElementById('recent-items');
  var defaultTitle = document.title;
  var busy = false;
  var hasReport = false;
  var lastSuccess = null;
  var reportController = null;
  var reportSeq = 0;
  var sugController = null;
  var sugSeq = 0;
  var sugTimer = null;
  var activeSuggestion = -1;
  var copyTimer = null;
  var recentKey = 'onepager.recent.v1';
  var recent = loadRecent();

  // ---------- 新交互所需的引用 ----------
  var topbarEl = document.getElementById('topbar');
  var progressEl = document.getElementById('progress');
  var toTopEl = document.getElementById('to-top');
  var tocEl = document.getElementById('toc');
  var tocInner = document.getElementById('toc-inner');
  var searchField = document.getElementById('search-field');
  var clearButton = document.getElementById('q-clear');
  var themeSeg = document.getElementById('theme-seg');
  var reduceMotion = !!(window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ---------- 主题：自动（跟随系统）/ 浅色 / 深色 ----------
  var themeKey = 'onepager.theme.v1';
  var themeMeta = document.getElementById('theme-color');
  var themeModes = ['auto', 'light', 'dark'];
  var themeNames = { auto: '跟随系统', light: '浅色', dark: '深色' };
  var themeButtons = themeSeg
    ? Array.prototype.slice.call(themeSeg.querySelectorAll('.seg-btn')) : [];
  var themeQuery = window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function currentThemeMode() {
    var mode = document.documentElement.getAttribute('data-theme-mode');
    return themeModes.indexOf(mode) >= 0 ? mode : 'auto';
  }

  function applyTheme(mode, persist) {
    if (themeModes.indexOf(mode) < 0) mode = 'auto';
    var dark = mode === 'dark' || (mode === 'auto' && themeQuery && themeQuery.matches);
    var root = document.documentElement;
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.setAttribute('data-theme-mode', mode);
    themeButtons.forEach(function (btn) {
      var on = btn.dataset.mode === mode;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = '主题：' + themeNames[mode];
    });
    if (themeMeta) themeMeta.setAttribute('content', dark ? '#000000' : '#F5F5F7');
    if (persist) {
      try { localStorage.setItem(themeKey, mode); } catch (e) {}
    }
  }

  applyTheme(currentThemeMode(), false);
  themeButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      applyTheme(btn.dataset.mode, true);
    });
  });
  if (themeQuery) {
    var onSystemTheme = function () {
      if (currentThemeMode() === 'auto') applyTheme('auto', false);
    };
    if (themeQuery.addEventListener) themeQuery.addEventListener('change', onSystemTheme);
    else if (themeQuery.addListener) themeQuery.addListener(onSystemTheme);
  }

  // ---------- 顶栏高度同步给吸顶导航 ----------
  function syncBarHeight() {
    if (!topbarEl) return;
    document.documentElement.style.setProperty('--bar-h', topbarEl.offsetHeight + 'px');
  }
  window.addEventListener('resize', syncBarHeight);
  syncBarHeight();

  function renderStage() {
    stage.ph.hidden = busy || hasReport;
    stage.load.hidden = !busy;
    stage.load.classList.toggle('with-report', hasReport);
    stage.err.hidden = !stage.err.textContent;
    stage.rpt.hidden = !hasReport;
    stage.rpt.classList.toggle('is-updating', busy && hasReport);
    stageEl.setAttribute('aria-busy', busy ? 'true' : 'false');
    go.textContent = busy && !hasReport ? '分析中' : (busy ? '重新分析' : '分析');
  }

  function readResponse(response) {
    return response.text().then(function (text) {
      var data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error('服务返回了无法识别的响应（HTTP ' + response.status + '）');
      }
      if (!response.ok) {
        throw new Error(data.error || '请求失败（HTTP ' + response.status + '）');
      }
      return data;
    });
  }

  function updateUrl(code, mode) {
    if (mode === 'none') return;
    var params = new URLSearchParams(location.search);
    if (params.get('q') === code) return;
    var url = new URL(location.href);
    url.searchParams.set('q', code);
    if (mode === 'replace') {
      history.replaceState({ q: code }, '', url.href);
    } else {
      history.pushState({ q: code }, '', url.href);
    }
  }

  // ---------- 搜索框辅助（清空按钮 / 快捷键提示） ----------
  function syncClear() {
    var has = !!input.value.trim();
    if (clearButton) clearButton.hidden = !has;
    if (searchField) searchField.classList.toggle('has-value', has);
  }

  if (clearButton) {
    clearButton.addEventListener('click', function () {
      input.value = '';
      syncClear();
      clearSuggestions();
      input.focus();
    });
  }

  function run(q, options) {
    options = options || {};
    q = (q || '').trim();
    if (!q) return;

    clearSuggestions();
    if (reportController) reportController.abort();
    var controller = new AbortController();
    var seq = ++reportSeq;
    var timedOut = false;
    reportController = controller;
    busy = true;
    stage.err.textContent = '';
    loadText.textContent = '正在抓取「' + q + '」的公开行情与财务数据…';
    renderStage();

    var t0 = Date.now();
    var elapsedTimer = setInterval(function () {
      var seconds = Math.round((Date.now() - t0) / 1000);
      loadText.textContent = '正在抓取「' + q + '」的公开行情与财务数据… ' + seconds + 's';
    }, 500);
    var timeoutTimer = setTimeout(function () {
      timedOut = true;
      controller.abort();
    }, 90000);

    fetch('/api/report?q=' + encodeURIComponent(q), { signal: controller.signal })
      .then(readResponse)
      .then(function (data) {
        if (seq !== reportSeq) return;
        if (!data.ok) throw new Error(data.error || '查询失败，请稍后重试');
        var code = String(data.code || q).trim();
        var name = String(data.name || data.title || q);
        var market = String(data.market || data.kind || '');
        stage.rpt.innerHTML = data.html;
        hasReport = true;
        lastSuccess = { code: code, name: name, market: market };
        input.value = code;
        syncClear();
        updateUrl(code, options.history || 'push');
        saveRecent(lastSuccess);
        document.title = (data.title || name + ' ' + code) + ' · 一页纸分析台';
        clearCopyFeedback();
        initReportEnhancements();
        window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      })
      .catch(function (error) {
        if (seq !== reportSeq) return;
        if (timedOut) {
          stage.err.textContent = '查询超过 90 秒，已停止等待。请稍后重试。' +
            (hasReport ? '上一份报告已保留。' : '');
        } else if (error.name === 'AbortError') {
          return;
        } else if (error.name === 'TypeError') {
          stage.err.textContent = '网络或服务异常：' + error.message;
        } else {
          stage.err.textContent = error.message || String(error);
        }
      })
      .then(function () {
        clearInterval(elapsedTimer);
        clearTimeout(timeoutTimer);
        if (seq !== reportSeq) return;
        busy = false;
        reportController = null;
        renderStage();
      });
  }

  function clearSuggestions() {
    clearTimeout(sugTimer);
    sugTimer = null;
    sugSeq += 1;
    if (sugController) {
      sugController.abort();
      sugController = null;
    }
    sug.textContent = '';
    activeSuggestion = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function renderSuggestions(items) {
    sug.textContent = '';
    activeSuggestion = -1;
    var fragment = document.createDocumentFragment();
    items.forEach(function (item, index) {
      var code = String(item.q || item.code || '');
      if (!code) return;
      var option = document.createElement('div');
      option.className = 'sug-i';
      option.id = 'sug-option-' + index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.setAttribute('aria-label', code + ' ' + (item.name || '') + ' ' + (item.market || ''));
      option.dataset.q = code;
      option.dataset.name = item.name || '';
      option.dataset.market = item.market || '';
      option.dataset.kind = item.kind || '';

      var codeEl = document.createElement('span');
      codeEl.className = 'c';
      codeEl.textContent = item.code || code;
      var nameEl = document.createElement('span');
      nameEl.className = 'n';
      nameEl.textContent = item.name || '';
      var marketEl = document.createElement('span');
      marketEl.className = 'm';
      marketEl.textContent = item.market || '';
      option.appendChild(codeEl);
      option.appendChild(nameEl);
      option.appendChild(marketEl);
      fragment.appendChild(option);
    });
    sug.appendChild(fragment);
    input.setAttribute('aria-expanded', sug.children.length ? 'true' : 'false');
  }

  function setSuggestionHint(text) {
    sug.textContent = '';
    activeSuggestion = -1;
    var hint = document.createElement('div');
    hint.className = 'sug-empty';
    hint.setAttribute('role', 'status');
    hint.textContent = text;
    sug.appendChild(hint);
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
  }

  function requestSuggestions(q) {
    var seq = ++sugSeq;
    var controller = new AbortController();
    sugController = controller;
    setSuggestionHint('搜索中…');
    fetch('/api/suggest?q=' + encodeURIComponent(q), { signal: controller.signal })
      .then(readResponse)
      .then(function (data) {
        if (seq !== sugSeq || input.value.trim() !== q) return;
        if (!data.ok) {
          setSuggestionHint(data.error || '搜索服务暂时不可用，请稍后重试');
          return;
        }
        var items = data.items || [];
        if (items.length) renderSuggestions(items);
        else setSuggestionHint('未找到相关标的，请检查名称或代码');
      })
      .catch(function (error) {
        if (seq !== sugSeq || input.value.trim() !== q) return;
        if (error && error.name === 'AbortError') return;
        setSuggestionHint('搜索服务连接失败，请检查网络后重试');
      });
  }

  function setActiveSuggestion(index) {
    var items = sug.querySelectorAll('.sug-i');
    if (!items.length) return;
    activeSuggestion = (index + items.length) % items.length;
    items.forEach(function (item, i) {
      var active = i === activeSuggestion;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    var current = items[activeSuggestion];
    input.setAttribute('aria-activedescendant', current.id);
    // 不用 scrollIntoView：嵌入预览的 iframe 里会连带滚动外层页面
    var top = current.offsetTop;
    var bottom = top + current.offsetHeight;
    if (top < sug.scrollTop) sug.scrollTop = top;
    else if (bottom > sug.scrollTop + sug.clientHeight) {
      sug.scrollTop = bottom - sug.clientHeight;
    }
  }

  function chooseSuggestion(item) {
    input.value = item.dataset.q;
    syncClear();
    clearSuggestions();
    run(input.value);
  }

  function loadRecent() {
    try {
      var value = JSON.parse(localStorage.getItem(recentKey) || '[]');
      if (!Array.isArray(value)) return [];
      return value.filter(function (item) {
        return item && typeof item.code === 'string' && item.code;
      }).slice(0, 6);
    } catch (e) {
      return [];
    }
  }

  function saveRecent(item) {
    recent = recent.filter(function (old) { return old.code !== item.code; });
    recent.unshift({ code: item.code, name: item.name, market: item.market });
    recent = recent.slice(0, 6);
    try {
      localStorage.setItem(recentKey, JSON.stringify(recent));
    } catch (e) {
      // 存储不可用时仍保留本次会话中的最近查询。
    }
    renderRecent();
  }

  function renderRecent() {
    recentItems.textContent = '';
    recentBox.hidden = !recent.length;
    recent.forEach(function (item) {
      var button = document.createElement('button');
      button.type = 'button';
      button.dataset.code = item.code;
      button.setAttribute('aria-label', '查询 ' + (item.name || item.code) + ' ' + item.code);
      var name = document.createElement('span');
      name.className = 'recent-name';
      name.textContent = item.name || item.code;
      var code = document.createElement('span');
      code.className = 'recent-code';
      code.textContent = item.code;
      button.appendChild(name);
      button.appendChild(code);
      if (item.market) {
        var market = document.createElement('span');
        market.className = 'recent-market';
        market.textContent = item.market;
        button.appendChild(market);
      }
      recentItems.appendChild(button);
    });
  }

  function clearCopyFeedback() {
    clearTimeout(copyTimer);
    copyButton.classList.remove('ok');
    copyButton.textContent = '复制链接';
  }

  function copyFeedback(text, ok) {
    clearTimeout(copyTimer);
    copyButton.textContent = text;
    copyButton.classList.toggle('ok', !!ok);
    copyTimer = setTimeout(function () {
      copyButton.textContent = '复制链接';
      copyButton.classList.remove('ok');
    }, 1800);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        if (document.execCommand('copy')) resolve();
        else reject(new Error('copy failed'));
      } catch (e) {
        reject(e);
      } finally {
        document.body.removeChild(area);
      }
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    run(input.value);
  });

  document.getElementById('quick').addEventListener('click', function (event) {
    var button = event.target.closest('button[data-q]');
    if (!button) return;
    input.value = button.dataset.q;
    syncClear();
    run(input.value);
  });

  // ---------- 近期热门：服务端按成交额 + 量比排出各市场头部 ----------
  var quickBox = document.getElementById('quick');
  var hotSeq = 0;

  function hotTitle(item) {
    var bits = [];
    if (item.market) bits.push(item.market);
    if (item.extra) bits.push(item.extra);
    if (item.amount_txt) bits.push('成交额 ' + item.amount_txt);
    if (typeof item.vr === 'number') {
      bits.push('量比 ' + (item.vr >= 9.99 ? '9.99+' : item.vr.toFixed(2)));
    }
    if (item.heat) bits.push('热度 ' + item.heat + '/100');
    return bits.join(' · ');
  }

  function renderHot(groups) {
    var frag = document.createDocumentFragment();
    var count = 0;
    groups.forEach(function (group) {
      (group.items || []).forEach(function (item, idx) {
        if (!item || !item.q) return;
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'hot-chip';
        button.dataset.q = item.q;
        // 窄屏放不下 12 个：每组只留头名，A 股保留 3 席
        if (idx > 0 && group.market !== 'A股') button.dataset.hideSm = '1';
        button.title = hotTitle(item);
        button.setAttribute('aria-label',
          '查询 ' + item.name + ' ' + item.code + '，' + (item.market || ''));
        var name = document.createElement('span');
        name.className = 'hot-name';
        name.textContent = item.name || item.code;
        button.appendChild(name);
        if (typeof item.chg === 'number') {
          var chg = document.createElement('span');
          chg.className = 'hot-chg ' +
            (item.chg > 0 ? 'up' : item.chg < 0 ? 'down' : 'flat');
          chg.textContent = (item.chg > 0 ? '+' : '') + item.chg.toFixed(2) + '%';
          button.appendChild(chg);
        }
        frag.appendChild(button);
        count += 1;
      });
    });
    if (!count) return;
    quickBox.querySelectorAll('button[data-q]').forEach(function (old) {
      old.parentNode.removeChild(old);
    });
    quickBox.insertBefore(frag, copyButton);
    quickBox.classList.add('is-hot');
  }

  function loadHot() {
    var seq = ++hotSeq;
    fetch('/api/hot')
      .then(readResponse)
      .then(function (data) {
        if (seq !== hotSeq) return;
        if (!data || !data.ok || !data.groups || !data.groups.length) return;
        renderHot(data.groups);
        var label = quickBox.querySelector('.quick-t');
        if (label && data.as_of) {
          label.title = '截至 ' + data.as_of + ' · ' + (data.caliber || '');
        }
      })
      .catch(function () {
        // 取不到热度就保留页面里的静态示例清单，并把标签改成如实的说法
        var label = quickBox.querySelector('.quick-t');
        if (label && !quickBox.classList.contains('is-hot')) label.textContent = '常见品种：';
      });
  }

  input.addEventListener('input', function () {
    var q = input.value.trim();
    syncClear();
    clearSuggestions();
    if (!q) return;
    sugTimer = setTimeout(function () { requestSuggestions(q); }, 200);
  });

  input.addEventListener('keydown', function (event) {
    var items = sug.querySelectorAll('.sug-i');
    if (event.key === 'ArrowDown' && items.length) {
      event.preventDefault();
      setActiveSuggestion(activeSuggestion + 1);
    } else if (event.key === 'ArrowUp' && items.length) {
      event.preventDefault();
      setActiveSuggestion(activeSuggestion < 0 ? items.length - 1 : activeSuggestion - 1);
    } else if (event.key === 'Enter' && activeSuggestion >= 0 && items[activeSuggestion]) {
      event.preventDefault();
      chooseSuggestion(items[activeSuggestion]);
    } else if (event.key === 'Escape') {
      clearSuggestions();
    }
  });

  sug.addEventListener('click', function (event) {
    var item = event.target.closest('.sug-i');
    if (item) chooseSuggestion(item);
  });

  document.addEventListener('click', function (event) {
    if (!event.target.closest('.search')) clearSuggestions();
  });

  // 键盘快捷键：/ 或 ⌘K / Ctrl+K 聚焦搜索框
  document.addEventListener('keydown', function (event) {
    if (event.defaultPrevented || event.altKey) return;
    var active = document.activeElement;
    var tag = active && active.tagName ? active.tagName.toLowerCase() : '';
    var typing = tag === 'input' || tag === 'textarea' ||
      (active && active.isContentEditable);
    if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) ||
        (event.key === '/' && !typing)) {
      event.preventDefault();
      input.focus();
      input.select();
    }
  });

  recentItems.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-code]');
    if (!button) return;
    input.value = button.dataset.code;
    syncClear();
    run(input.value);
  });

  copyButton.addEventListener('click', function () {
    if (!lastSuccess) {
      copyFeedback('暂无可复制链接', false);
      return;
    }
    var url = new URL(location.href);
    url.searchParams.set('q', lastSuccess.code);
    url.hash = '';
    copyText(url.href).then(function () {
      copyFeedback('已复制', true);
    }).catch(function () {
      copyFeedback('复制失败', false);
    });
  });

  // ---------- 报告增强：章节导航 / 滚动进度 / 入场动效 / 回到顶部 ----------
  var tocTargets = [];
  var revealObserver = null;

  function buildToc() {
    tocTargets = [];
    if (!tocInner || !tocEl) return;
    tocInner.textContent = '';
    var cards = stage.rpt.querySelectorAll('.card');
    Array.prototype.forEach.call(cards, function (card, i) {
      var h = card.querySelector('.card-h h2');
      if (!h) return;
      var numEl = h.querySelector('.num');
      var num = numEl ? numEl.textContent.trim() : '';
      var raw = h.textContent || '';
      if (numEl) raw = raw.replace(numEl.textContent, '');
      var stripped = (raw.trim().replace(/^[一二三四五六七八九十]+、/, '') || raw).trim();
      if (!stripped) return;
      // 卡片标题里「01」与「一、基本面」语义重复：去掉汉字序号，只保留 01 + 短标题
      h.textContent = '';
      if (numEl) h.appendChild(numEl.cloneNode(true));
      h.appendChild(document.createTextNode(stripped));
      var id = 'sec-' + i;
      card.id = id;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toc-i';
      btn.dataset.target = id;
      if (num) {
        var n = document.createElement('span');
        n.className = 'toc-n';
        n.textContent = num;
        btn.appendChild(n);
      }
      var t = document.createElement('span');
      t.className = 'toc-t';
      t.textContent = stripped;
      btn.appendChild(t);
      tocInner.appendChild(btn);
      tocTargets.push({ el: card, btn: btn });
    });
    tocEl.hidden = tocTargets.length < 2;
    setActiveToc(0, true);
  }

  function setActiveToc(index, force) {
    tocTargets.forEach(function (it, i) {
      var on = i === index;
      if (force || it.btn.classList.contains('is-active') !== on) {
        it.btn.classList.toggle('is-active', on);
        if (on) it.btn.setAttribute('aria-current', 'true');
        else it.btn.removeAttribute('aria-current');
      }
    });
    var cur = tocTargets[index];
    if (cur && tocInner) {
      // 让当前章节的胶囊保持在导航条可视范围内（横向滚动，不用 scrollIntoView）
      var left = cur.btn.offsetLeft - tocInner.offsetLeft;
      var right = left + cur.btn.offsetWidth;
      if (left < tocInner.scrollLeft) tocInner.scrollLeft = Math.max(0, left - 18);
      else if (right > tocInner.scrollLeft + tocInner.clientWidth) {
        tocInner.scrollLeft = right - tocInner.clientWidth + 18;
      }
    }
  }

  function clearToc() {
    tocTargets = [];
    if (tocInner) tocInner.textContent = '';
    if (tocEl) tocEl.hidden = true;
  }

  function scrollToEl(el) {
    var bar = (topbarEl ? topbarEl.offsetHeight : 0) +
      (tocEl && !tocEl.hidden ? tocEl.offsetHeight : 0);
    var y = el.getBoundingClientRect().top + window.pageYOffset - bar - 16;
    window.scrollTo({ top: Math.max(0, y), behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  if (tocInner) {
    tocInner.addEventListener('click', function (event) {
      var btn = event.target.closest('.toc-i');
      if (!btn) return;
      var target = document.getElementById(btn.dataset.target);
      if (target) scrollToEl(target);
    });
  }

  function initReveal() {
    var items = stage.rpt.querySelectorAll('.card, .rates');
    Array.prototype.forEach.call(items, function (el) { el.classList.add('reveal'); });
    if (!('IntersectionObserver' in window) || reduceMotion) {
      Array.prototype.forEach.call(items, function (el) { el.classList.add('in'); });
      return;
    }
    if (revealObserver) revealObserver.disconnect();
    revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) {
          en.target.classList.add('in');
          revealObserver.unobserve(en.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.02 });
    Array.prototype.forEach.call(items, function (el) { revealObserver.observe(el); });
  }

  function initReportEnhancements() {
    if (revealObserver) revealObserver.disconnect();
    buildToc();
    initReveal();
    handleScroll();
  }

  // 滚动处理（rAF 节流）：进度条 / 当前章节 / 回到顶部
  var ticking = false;

  function updateProgress() {
    if (!progressEl) return;
    var doc = document.documentElement;
    var max = doc.scrollHeight - window.innerHeight;
    var p = max > 0 ? Math.min(1, Math.max(0, window.pageYOffset / max)) : 0;
    progressEl.style.transform = 'scaleX(' + p + ')';
    progressEl.classList.toggle('on', hasReport && p > 0.01);
  }

  function updateActiveToc() {
    if (!tocTargets.length || !tocEl || tocEl.hidden) return;
    var offset = (topbarEl ? topbarEl.offsetHeight : 0) + tocEl.offsetHeight + 28;
    var idx = 0;
    for (var i = 0; i < tocTargets.length; i++) {
      if (tocTargets[i].el.getBoundingClientRect().top - offset <= 0) idx = i;
    }
    setActiveToc(idx);
  }

  function updateBackTop() {
    if (!toTopEl) return;
    toTopEl.classList.toggle('on', window.pageYOffset > 480);
  }

  function handleScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(function () {
      ticking = false;
      updateProgress();
      updateActiveToc();
      updateBackTop();
    });
  }

  window.addEventListener('scroll', handleScroll, { passive: true });

  if (toTopEl) {
    toTopEl.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      input.focus({ preventScroll: true });
    });
  }

  // 回到初始页：清空输入与报告，回到占位页（保留其它查询参数）
  function clearToHome(push) {
    if (reportController) reportController.abort();
    reportSeq += 1;
    reportController = null;
    clearSuggestions();
    busy = false;
    hasReport = false;
    lastSuccess = null;
    if (revealObserver) revealObserver.disconnect();
    stage.rpt.textContent = '';
    stage.err.textContent = '';
    clearToc();
    clearCopyFeedback();
    input.value = '';
    syncClear();
    document.title = defaultTitle;
    renderStage();
    if (push) {
      var url = new URL(location.href);
      url.searchParams.delete('q');
      url.hash = '';
      history.pushState({ q: null }, '', url.href);
      window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    }
    input.focus();
    handleScroll();
  }

  document.getElementById('home').addEventListener('click', function () {
    var onHome = !hasReport && !lastSuccess &&
      !new URLSearchParams(location.search).get('q');
    clearToHome(!onHome);        // 已经在首页就不再压一条历史记录
  });

  window.addEventListener('popstate', function () {
    var q = new URLSearchParams(location.search).get('q');
    if (q) {
      input.value = q;
      syncClear();
      run(q, { history: 'none' });
      return;
    }
    clearToHome(false);
  });

  // 视口变化后（如移动端顶栏换行）重新同步吸顶偏移
  window.addEventListener('resize', function () {
    syncBarHeight();
    handleScroll();
  });

  renderRecent();
  renderStage();
  syncClear();
  loadHot();
  var initialQuery = new URLSearchParams(location.search).get('q');
  if (initialQuery) {
    input.value = initialQuery;
    syncClear();
    run(initialQuery, { history: 'replace' });
  }
  input.focus();
})();
