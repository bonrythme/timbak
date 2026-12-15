// Page de dépôt du client (T3.3 étape 2, ADR-042). JavaScript simple, sans compilation ni dépendance.
// Règle : tout texte venu du serveur passe par textContent ; aucun HTML n'est jamais interprété.
"use strict";

(function () {
  var TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
  var MAX_SIDE = 1600;
  var MAX_PHOTO_BYTES = 3 * 1024 * 1024;
  var MAX_PDF_BYTES = 10 * 1024 * 1024;
  var MAX_FILES = 10;
  var token = (window.location.hash || "").slice(1);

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
  }
  function invalidLink() {
    byId("head").hidden = true;
    byId("pieces").hidden = true;
    byId("info").hidden = true;
    setStatus("Ce lien n'est plus valable. Demandez un nouveau lien à l'entreprise qui vous l'a envoyé.", "warn");
  }

  function load(message) {
    if (!TOKEN_FORMAT.test(token)) return invalidLink();
    fetch("/depot/etat", { headers: { "x-depot-token": token }, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" })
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
        if (data) render(data, message);
      })
      .catch(function () {
        setStatus("Pas de connexion. Vérifiez votre réseau, puis rechargez la page.", "warn");
      });
  }

  function stateOf(p) {
    if (p.state === "A_REFAIRE") return { text: "À refaire" + (p.reason ? " : " + p.reason : ""), cls: "state redo" };
    if (p.state === "RECUE") return { text: "Reçue", cls: "state done" };
    if (p.state === "ACCEPTEE") return { text: "Reçue et acceptée", cls: "state done" };
    return { text: "À déposer", cls: "state todo" };
  }

  function render(data, message) {
    byId("title").textContent = "Dossier : " + data.folderTitle;
    byId("by").textContent = "Demandé par " + data.companyName;
    byId("head").hidden = false;
    var info = byId("info");
    info.textContent = "Vos pièces sont lues par un outil automatique hébergé en Europe pour aider " + data.companyName + " à les vérifier.";
    info.hidden = false;
    var list = byId("pieces");
    while (list.firstChild) list.removeChild(list.firstChild);
    data.pieces.forEach(function (p) {
      list.appendChild(card(p));
    });
    list.hidden = false;
    var left = data.pieces.filter(function (p) {
      return p.state === "A_DEPOSER" || p.state === "A_REFAIRE";
    }).length;
    if (left === 0) setStatus(message ? message + " Tout est déposé. Merci !" : "Tout est déposé. Merci !", "ok");
    else if (message) setStatus(message, "ok");
    else setStatus(left === 1 ? "Il reste 1 pièce à déposer." : "Il reste " + left + " pièces à déposer.", "");
  }

  function picker(p, accept, capture, label, primary) {
    var input = el("input");
    input.type = "file";
    input.accept = accept;
    if (capture) input.setAttribute("capture", "environment");
    var button = el("button", primary ? "primary" : "", label);
    button.type = "button";
    button.addEventListener("click", function () {
      input.click();
    });
    input.addEventListener("change", function () {
      var f = input.files && input.files[0];
      input.value = "";
      if (f) send(p, f, button);
    });
    return [input, button];
  }

  function card(p) {
    var li = el("li");
    li.appendChild(el("h2", "", p.label));
    if (p.instructions) li.appendChild(el("p", "hint", p.instructions));
    var st = stateOf(p);
    li.appendChild(el("p", st.cls, st.text));
    if (p.files > 0) li.appendChild(el("p", "hint", p.files === 1 ? "1 fichier reçu" : p.files + " fichiers reçus"));
    if (p.state === "ACCEPTEE" || p.files >= MAX_FILES) return li;
    var actions = el("div", "actions");
    var photos = p.accept === "PHOTO" || p.accept === "LES_DEUX";
    var pdfs = p.accept === "PDF" || p.accept === "LES_DEUX";
    var again = p.files > 0 && p.state !== "A_REFAIRE";
    if (photos) picker(p, "image/*", true, again ? "Ajouter une photo" : "Prendre une photo", true).forEach(function (n) {
      actions.appendChild(n);
    });
    picker(p, pdfs && photos ? "image/*,application/pdf" : pdfs ? "application/pdf" : "image/*", false, again ? "Ajouter un fichier" : "Choisir un fichier", !photos).forEach(function (n) {
      actions.appendChild(n);
    });
    li.appendChild(actions);
    return li;
  }

  // Photo réduite à 1 600 px et ré-encodée en JPEG par le navigateur : l'orientation est appliquée et les
  // métadonnées (position GPS, appareil) disparaissent avant l'envoi.
  function shrink(file) {
    var open = window.createImageBitmap
      ? window.createImageBitmap(file, { imageOrientation: "from-image" })
      : new Promise(function (resolve, reject) {
          var img = new Image();
          var url = URL.createObjectURL(file);
          img.onload = function () {
            URL.revokeObjectURL(url);
            resolve(img);
          };
          img.onerror = function () {
            URL.revokeObjectURL(url);
            reject(new Error("image"));
          };
          img.src = url;
        });
    return open.then(function (img) {
      var w = img.width;
      var h = img.height;
      var scale = Math.min(1, MAX_SIDE / Math.max(w, h));
      var canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      return new Promise(function (resolve, reject) {
        canvas.toBlob(
          function (blob) {
            if (blob) resolve(blob);
            else reject(new Error("image"));
          },
          "image/jpeg",
          0.8,
        );
      });
    });
  }

  var ERRORS = {
    415: "Ce fichier n'est pas une photo ni un PDF.",
    413: "Fichier trop lourd.",
    429: "Trop d'envois pour l'instant. Réessayez plus tard.",
  };
  var CODES = {
    TROP_DE_FICHIERS: "Vous avez déjà envoyé 10 fichiers pour cette pièce.",
    PIECE_FERMEE: "Cette pièce est déjà acceptée.",
    DOSSIER_PLEIN: "Le dossier est plein. Contactez l'entreprise.",
    PLACE_PLEINE: "Le dossier est plein. Contactez l'entreprise.",
    FORMAT_REFUSE: "Ce type de fichier n'est pas demandé pour cette pièce.",
  };

  function send(p, file, button) {
    var isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
    var isImage = !isPdf && /^image\//.test(file.type || "");
    if (!isPdf && !isImage) return setStatus(ERRORS[415], "warn");
    if (isPdf && file.size > MAX_PDF_BYTES) return setStatus(ERRORS[413], "warn");
    button.disabled = true;
    setStatus("Envoi en cours…", "");
    var body = isPdf ? Promise.resolve(file) : shrink(file);
    body
      .then(function (blob) {
        if (!isPdf && blob.size > MAX_PHOTO_BYTES) throw new Error("lourd");
        return fetch("/depot/pieces/" + encodeURIComponent(p.id), {
          method: "POST",
          headers: { "x-depot-token": token, "content-type": isPdf ? "application/pdf" : "image/jpeg" },
          body: blob,
          cache: "no-store",
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
      })
      .then(function (r) {
        if (r.ok) return load("Merci, c'est reçu.");
        if (r.status === 404) return invalidLink();
        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (j) {
            setStatus(CODES[j && j.error] || ERRORS[r.status] || "L'envoi n'a pas abouti. Réessayez.", "warn");
          });
      })
      .catch(function (e) {
        setStatus(e && e.message === "lourd" ? ERRORS[413] : isImage ? "Cette photo n'a pas pu être lue. Essayez une autre photo." : "L'envoi n'a pas abouti. Réessayez.", "warn");
      })
      .then(function () {
        button.disabled = false;
      });
  }

  window.addEventListener("hashchange", function () {
    token = (window.location.hash || "").slice(1);
    load();
  });
  load();
})();
