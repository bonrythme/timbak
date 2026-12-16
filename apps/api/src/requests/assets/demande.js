// Page du lien de demande (T4.1 étape 2, ADR-045). JavaScript simple, sans compilation ni dépendance.
// Règle : tout texte venu du serveur passe par textContent ; aucun HTML n'est jamais interprété.
"use strict";

(function () {
  var TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
  var token = (window.location.hash || "").slice(1);
  var issuedAt = "";
  var companyName = "";
  var sending = false;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function byId(id) {
    return document.getElementById(id);
  }
  function setStatus(text, tone) {
    var s = byId("status");
    s.textContent = text;
    s.className = tone || "";
    s.hidden = !text;
  }
  function showError(text) {
    var e = byId("error");
    e.textContent = text || "";
    e.hidden = !text;
    if (text) e.scrollIntoView({ block: "center" });
  }
  function invalidLink() {
    byId("head").hidden = true;
    byId("form").hidden = true;
    byId("info").hidden = true;
    setStatus("Ce lien n'est plus valable. Demandez un nouveau lien à l'entreprise qui vous l'a envoyé.", "warn");
  }
  function headers() {
    return { "x-demande-token": token, "content-type": "application/json" };
  }

  function load() {
    if (!TOKEN_FORMAT.test(token)) return invalidLink();
    fetch("/demande/formulaire", { headers: { "x-demande-token": token }, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" })
      .then(function (r) {
        if (r.status === 429) {
          setStatus("Trop d'essais. Patientez une minute, puis rechargez la page.", "warn");
          return null;
        }
        if (!r.ok) {
          invalidLink();
          return null;
        }
        return r.json();
      })
      .then(function (data) {
        if (data) render(data);
      })
      .catch(function () {
        setStatus("Pas de connexion. Vérifiez votre réseau, puis rechargez la page.", "warn");
      });
  }

  function render(data) {
    companyName = String(data.companyName || "");
    issuedAt = String(data.issuedAt || "");
    byId("by").textContent = companyName;
    byId("head").hidden = false;
    var list = byId("items");
    while (list.firstChild) list.removeChild(list.firstChild);
    var items = Array.isArray(data.items) ? data.items : [];
    items.forEach(function (it, i) {
      var li = el("li");
      var label = el("label", "item");
      var box = el("input");
      box.type = "checkbox";
      box.id = "item-" + i;
      box.setAttribute("data-item", String(it.id));
      label.appendChild(box);
      label.appendChild(el("span", null, it.label));
      var qty = el("span", "qty");
      var input = el("input");
      input.type = "text";
      input.inputMode = "decimal";
      input.maxLength = 12;
      input.value = "1";
      input.id = "qty-" + i;
      input.setAttribute("aria-label", "Quantité pour " + it.label + " (" + it.unit + ")");
      input.disabled = true;
      box.addEventListener("change", function () {
        input.disabled = !box.checked;
      });
      qty.appendChild(input);
      qty.appendChild(el("span", null, it.unit));
      li.appendChild(label);
      li.appendChild(qty);
      list.appendChild(li);
    });
    byId("items-box").hidden = items.length === 0;
    byId("info").textContent = String(data.info || "");
    byId("info").hidden = !data.info;
    setStatus("", "");
    byId("form").hidden = false;
  }

  function value(id) {
    return byId(id).value.trim();
  }
  function collect() {
    var items = [];
    var boxes = document.querySelectorAll("#items input[type=checkbox]");
    for (var i = 0; i < boxes.length; i++) {
      if (!boxes[i].checked) continue;
      var qty = byId("qty-" + i).value.trim();
      items.push({ itemId: boxes[i].getAttribute("data-item"), qty: qty || "1" });
    }
    var when = document.querySelector("input[name=when]:checked");
    var body = { name: value("name"), items: items, when: when ? when.value : "ASAP", trap: byId("website").value, issuedAt: issuedAt };
    ["phone", "email", "address", "other", "details"].forEach(function (k) {
      var v = value(k);
      if (v) body[k] = v;
    });
    if (body.when === "DATE" && value("date")) body.date = value("date");
    return body;
  }
  function check(body) {
    if (!body.items.length && !body.other && !body.details) return "Indiquez ce dont vous avez besoin.";
    if (!body.name) return "Indiquez votre nom.";
    if (!body.phone && !body.email) return "Indiquez un téléphone ou un email pour qu'on vous réponde.";
    // Vérifiée ici : une faute de frappe ne consomme pas l'un des quelques envois permis par heure.
    if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(body.email)) return "Vérifiez votre email.";
    if (body.when === "DATE" && !body.date) return "Choisissez la date souhaitée.";
    return null;
  }

  function done() {
    byId("form").hidden = true;
    byId("info").hidden = true;
    setStatus("Merci, votre demande est bien arrivée chez " + companyName + ".", "ok");
  }

  function send(event) {
    event.preventDefault();
    if (sending) return;
    var body = collect();
    var problem = check(body);
    showError(problem);
    if (problem) return;
    sending = true;
    var button = byId("send");
    button.disabled = true;
    fetch("/demande/envoi", { method: "POST", headers: headers(), body: JSON.stringify(body), cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" })
      .then(function (r) {
        if (r.status === 201) return done();
        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (err) {
            if (r.status === 404) return invalidLink();
            if (r.status === 429) return showError("Trop de demandes pour l'instant, réessayez plus tard.");
            if (err && err.error === "PAGE_A_RECHARGER") return showError("Rechargez la page pour envoyer votre demande.");
            if (err && err.error === "DEMANDE_VIDE") return showError("Indiquez ce dont vous avez besoin.");
            if (r.status === 413) return showError("Votre texte est trop long. Raccourcissez-le, puis réessayez.");
            showError("Vérifiez les champs : un nom, et un téléphone ou un email valables.");
          });
      })
      .catch(function () {
        showError("Pas de connexion. Vérifiez votre réseau, puis réessayez.");
      })
      .then(function () {
        sending = false;
        button.disabled = false;
      });
  }

  document.addEventListener("DOMContentLoaded", function () {
    var radios = document.querySelectorAll("input[name=when]");
    for (var i = 0; i < radios.length; i++) {
      radios[i].addEventListener("change", function () {
        var checked = document.querySelector("input[name=when]:checked");
        byId("date").hidden = !checked || checked.value !== "DATE";
      });
    }
    byId("form").addEventListener("submit", send);
    load();
  });
})();
