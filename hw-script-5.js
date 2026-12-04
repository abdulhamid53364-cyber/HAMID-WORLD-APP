
  // Safe storage wrapper to prevent WebView crashes
  const safeStore = {
    get(k, fallback) {
      try { return localStorage.getItem(k) || fallback; } catch (e) { return fallback; }
    },
    set(k, v) {
      try { localStorage.setItem(k, v); } catch (e) {}
    }
  };

  let currentEngine = 'google';
  let expectedOtp = null;

  window.addEventListener('DOMContentLoaded', () => {
    const savedName = safeStore.get('hw_user', 'Abdul');
    document.getElementById('userLabel').textContent = `Hi, ${savedName} • Verified`;
  });

  function switchTab(id, el) {
    document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('.nav button').forEach(b => b.classList.remove('active'));
    document.getElementById('tab-' + id).classList.add('active');
    el.classList.add('active');
  }

  function setEngine(el) {
    document.querySelectorAll('#tab-search .chip[data-engine]').forEach(c => c.classList.remove('active'));
    el.classList.add('active');
    currentEngine = el.getAttribute('data-engine');
  }

  function openDirect(url) {
    // Same-window navigation prevents WebIntoApp popup crashes
    window.location.href = url;
  }

  function runSearch() {
    const q = document.getElementById('searchInput').value.trim();
    if (!q) return;
    const enc = encodeURIComponent(q);
    const map = {
      google: `https://www.google.com/search?q=${enc}`,
      images: `https://www.google.com/search?tbm=isch&q=${enc}`,
      videos: `https://www.google.com/search?tbm=vid&q=${enc}`,
      news: `https://www.google.com/search?tbm=nws&q=${enc}`,
      bing: `https://www.bing.com/search?q=${enc}`,
      ddg: `https://duckduckgo.com/?q=${enc}`,
      youtube: `https://www.youtube.com/results?search_query=${enc}`
    };
    openDirect(map[currentEngine] || map.google);
  }

  function quickSearch(term) {
    document.getElementById('searchInput').value = term;
    runSearch();
  }

  function sendMsg() {
    const inp = document.getElementById('chatInput');
    const txt = inp.value.trim();
    if (!txt) return;
    const box = document.getElementById('chatBox');
    const m = document.createElement('div');
    m.className = 'msg me';
    m.textContent = txt;
    box.appendChild(m);
    inp.value = '';
    box.scrollTop = box.scrollHeight;
  }

  // Crash-proof call handler for WebViews without mic/camera permissions
  function safeCall(type) {
    const status = document.getElementById('callStatus');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      status.textContent = `${type} call is not supported in this browser wrapper.`;
      return;
    }
    status.textContent = `Requesting ${type.toLowerCase()} permission...`;
    navigator.mediaDevices.getUserMedia({ audio: true, video: type === 'Video' })
      .then(stream => {
        stream.getTracks().forEach(t => t.stop());
        status.textContent = `${type} hardware ready! Connect signaling server to dial.`;
      })
      .catch(() => {
        status.textContent = `${type} permission blocked in app settings (no crash).`;
      });
  }

  function buildPrompt() {
    const topic = document.getElementById('promptTopic').value.trim() || 'cinematic portrait';
    document.getElementById('promptOut').value =
      `${topic}, ultra-detailed natural skin texture, authentic facial proportions, 85mm lens, soft natural lighting, RAW photo, 4K resolution, no artificial smoothing`;
  }

  // Mini Arena game
  let arenaState = 'idle', arenaTimer = null, arenaStart = 0;
  function arenaTap() {
    const btn = document.getElementById('arenaBtn');
    const res = document.getElementById('arenaResult');
    if (arenaState === 'idle') {
      arenaState = 'waiting';
      btn.style.background = '#eab308';
      btn.textContent = 'Wait for Green...';
      res.textContent = '';
      arenaTimer = setTimeout(() => {
        arenaState = 'go';
        arenaStart = performance.now();
        btn.style.background = '#22c55e';
        btn.textContent = 'TAP NOW!';
      }, 1200 + Math.random() * 2000);
    } else if (arenaState === 'waiting') {
      clearTimeout(arenaTimer);
      arenaState = 'idle';
      btn.style.background = '';
      btn.textContent = 'Too Early! Tap to Retry';
    } else if (arenaState === 'go') {
      const ms = Math.round(performance.now() - arenaStart);
      arenaState = 'idle';
      btn.style.background = '';
      btn.textContent = 'Start Reflex Test';
      res.textContent = `Reaction Time: ${ms} ms`;
    }
  }


  // Firebase Email Authentication
  function openAuth() {
    document.getElementById('authModal').classList.add('open');
  }

  function closeAuth() {
    document.getElementById('authModal').classList.remove('open');
  }

  function authMessage(message) {
    document.getElementById('authStatus').textContent = message;
  }

  function getAuthInputs() {
    return {
      name: document.getElementById('authName').value.trim(),
      email: document.getElementById('authEmail').value.trim(),
      password: document.getElementById('authPassword').value
    };
  }

  function firebaseError(error) {
    const messages = {
      'auth/email-already-in-use': 'This email is already registered. Please login.',
      'auth/invalid-email': 'Please enter a valid email address.',
      'auth/weak-password': 'Password must contain at least 6 characters.',
      'auth/user-not-found': 'Account not found. Please sign up first.',
      'auth/wrong-password': 'Incorrect email or password.',
      'auth/invalid-credential': 'Incorrect email or password.',
      'auth/too-many-requests': 'Too many attempts. Please try again later.',
      'auth/network-request-failed': 'Network error. Check your internet.'
    };
    authMessage(messages[error.code] || 'Authentication failed. Please try again.');
  }

  async function emailSignup() {
    const {name, email, password} = getAuthInputs();
    if (!name || !email || !password) {
      authMessage('Enter your name, email and password.');
      return;
    }
    if (password.length < 6) {
      authMessage('Password must contain at least 6 characters.');
      return;
    }
    if (!window.firebase || !firebase.apps.length) {
      authMessage('Firebase could not load. Check internet and configuration.');
      return;
    }
    try {
      const result = await firebase.auth().createUserWithEmailAndPassword(email, password);
      await result.user.updateProfile({displayName: name});
      authMessage('Account created successfully!');
    } catch (error) {
      firebaseError(error);
    }
  }

  async function emailLogin() {
    const {email, password} = getAuthInputs();
    if (!email || !password) {
      authMessage('Enter your email and password.');
      return;
    }
    try {
      await firebase.auth().signInWithEmailAndPassword(email, password);
    } catch (error) {
      firebaseError(error);
    }
  }

  async function resetPassword() {
    const email = document.getElementById('authEmail').value.trim();
    if (!email) {
      authMessage('Enter your email first.');
      return;
    }
    try {
      await firebase.auth().sendPasswordResetEmail(email);
      authMessage('Password reset email sent. Check your inbox.');
    } catch (error) {
      firebaseError(error);
    }
  }

  const HW_API_URL = 'http://127.0.0.1:3101';

  if (window.firebase && firebase.apps.length) {
    firebase.auth().onAuthStateChanged(async user => {
      if (user) {
        const name = user.displayName || user.email.split('@')[0];
        safeStore.set('hw_user', name);
        document.getElementById('userLabel').textContent = `Hi, ${name}`;

        try {
          const token = await user.getIdToken();
          const response = await fetch(`${HW_API_URL}/api/me`, {
            headers: { Authorization: `Bearer ${token}` }
          });

          const data = await response.json();

          if (!response.ok) {
            throw new Error(data.error || 'Backend authentication failed');
          }

          console.log('HAMID WORLD backend authenticated:', data.uid);
          authMessage('Signed in successfully.');
          closeAuth();
        } catch (error) {
          console.error('Backend authentication error:', error);
          authMessage('Login successful, but backend connection failed.');
        }
      } else {
        safeStore.set('hw_user', 'Abdul');
        document.getElementById('userLabel').textContent = 'Login';
      }
    });
  } else {
    console.error('Firebase SDK or configuration failed to load.');
  }

