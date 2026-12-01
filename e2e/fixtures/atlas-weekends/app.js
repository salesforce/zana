(() => {
  const { trips, itinerary } = globalThis.atlasData;
  const content = document.querySelector('#content');
  const notice = document.querySelector('#notice');
  const count = document.querySelector('[data-saved-count]');
  const storageKey = 'atlas-weekends.saved-trips';
  let savedTrips = new Set();
  let previousRoute;

  try {
    const records = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(records)) savedTrips = new Set(records.filter((id) => trips.some((trip) => trip.id === id)));
  } catch {
    // File previews have an opaque origin and retain saves for the current visit.
  }

  function tripCard(trip, featured = false) {
    return `<a class="trip-card${featured ? ' featured' : ''}" href="#${trip.id}" aria-label="Explore ${trip.name}">
      <img src="${trip.image}" alt="">
      <span class="trip-copy"><span class="trip-meta">${trip.country} · ${trip.days} days</span>
      <span class="trip-name">${trip.name}</span></span>
      <span class="trip-arrow" aria-hidden="true">↗</span>
    </a>`;
  }

  function renderItinerary() {
    if (!itinerary) return '';
    return `<section class="itinerary" aria-labelledby="itinerary-title">
      <h2 id="itinerary-title">Your 3-day itinerary</h2>
      <ol>${itinerary.map(({ title, note }, index) => `<li><span class="day-no">Day ${index + 1}</span><div><h3>${title}</h3><p>${note}</p></div></li>`).join('')}</ol>
    </section>`;
  }

  function renderTrip(trip) {
    const saved = savedTrips.has(trip.id);
    const returningToSaved = previousRoute === 'saved';
    const returnPath = returningToSaved ? 'saved' : 'explore';
    content.innerHTML = `<div class="trip-hero">
        <img src="${trip.image}" alt="">
        <a class="back" href="#${returnPath}" aria-label="Back to ${returningToSaved ? 'saved trips' : 'explore'}">←</a>
        <p class="trip-meta">${trip.country} · ${trip.days} days</p><h1 tabindex="-1">${trip.name}</h1>
      </div>
      <article class="detail-copy">
        <h2>${trip.title}</h2><p>${trip.summary}</p>
        <button class="save" type="button" aria-pressed="${saved}">${saved ? '✓ Saved' : '♡ Save trip'}</button>
        ${trip.id === 'lisbon' ? renderItinerary() : ''}
      </article>`;
    content.querySelector('.save').addEventListener('click', (event) => {
      const button = event.currentTarget;
      const nowSaved = !savedTrips.has(trip.id);
      if (nowSaved) savedTrips.add(trip.id);
      else savedTrips.delete(trip.id);
      try { localStorage.setItem(storageKey, JSON.stringify([...savedTrips])); } catch { /* Sandbox storage can be unavailable. */ }
      button.setAttribute('aria-pressed', String(nowSaved));
      button.textContent = nowSaved ? '✓ Saved' : '♡ Save trip';
      notice.textContent = nowSaved ? `${trip.name} saved.` : `${trip.name} removed from Saved.`;
      updateNavigation(returnPath);
    });
  }

  function updateNavigation(route) {
    document.querySelectorAll('[data-nav]').forEach((link) => {
      if (link.dataset.nav === route) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    count.textContent = String(savedTrips.size);
    count.hidden = savedTrips.size === 0;
  }

  function render(moveFocus = false) {
    const route = location.hash.slice(1);
    const trip = trips.find(({ id }) => id === route);
    if (trip) {
      renderTrip(trip);
    } else if (route === 'saved') {
      const saved = trips.filter(({ id }) => savedTrips.has(id));
      const copy = saved.length ? 'A little closer to going.' : 'Save a trip to find it here later.';
      content.innerHTML = `<section class="saved"><p class="eyebrow">Your shortlist</p><h1 tabindex="-1">Saved trips</h1><p>${copy}</p></section>
        <div class="trips saved-cards">${saved.map((item) => tripCard(item, true)).join('')}</div>`;
    } else {
      content.innerHTML = `<section class="intro"><p class="eyebrow">Portugal &amp; Spain</p><h1 tabindex="-1">Find your next escape.</h1>
        <p>Three city breaks for a long weekend.</p></section>
        <div class="trips">${trips.map((item, index) => tripCard(item, index === 0)).join('')}</div>`;
    }
    updateNavigation(route === 'saved' || (trip && previousRoute === 'saved') ? 'saved' : 'explore');
    previousRoute = route;
    if (moveFocus) {
      scrollTo(0, 0);
      content.querySelector('h1').focus({ preventScroll: true });
    }
  }

  addEventListener('hashchange', () => render(true));
  render();
})();
