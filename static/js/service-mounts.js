for (const editor of document.querySelectorAll("[data-volume-formset]")) {
  const rows = editor.querySelector("[data-volume-rows]");
  const template = editor.querySelector("[data-volume-template]");
  const total = editor.querySelector('input[name="mounts-TOTAL_FORMS"]');
  const maximum = Number(editor.querySelector('input[name="mounts-MAX_NUM_FORMS"]').value);
  const add = editor.querySelector("[data-volume-add]");
  const empty = editor.querySelector("[data-volume-empty]");

  function adjust(row) {
    const type = row.querySelector('select[name$="-type"]').value;
    for (const field of row.querySelectorAll("[data-volume-for]")) {
      field.hidden = field.dataset.volumeFor !== type;
      field.querySelector("input").disabled = field.hidden;
    }
  }

  function updateCount() {
    const count = rows.querySelectorAll("[data-volume-row]:not([hidden])").length;
    add.disabled = count >= maximum;
    empty.hidden = count > 0;
  }

  function initialize(row) {
    if (/^(true|on|1)$/i.test(row.querySelector('input[name$="-DELETE"]').value)) row.hidden = true;
    adjust(row);
  }

  for (const row of rows.children) initialize(row);
  updateCount();

  add.addEventListener("click", () => {
    const replacement = rows.querySelector("[data-volume-row][hidden]");
    const index = replacement ? replacement.dataset.volumeIndex.split("-").at(-1) : total.value;
    const fragment = document.createElement("template");
    fragment.innerHTML = template.innerHTML.replaceAll("__prefix__", index);
    const row = fragment.content.firstElementChild;
    if (replacement) replacement.replaceWith(row);
    else {
      rows.append(row);
      total.value = String(Number(index) + 1);
    }
    initialize(row);
    updateCount();
    row.querySelector("select").focus();
  });

  rows.addEventListener("change", (event) => {
    if (event.target.matches('select[name$="-type"]')) adjust(event.target.closest("[data-volume-row]"));
  });
  rows.addEventListener("click", (event) => {
    const button = event.target.closest("[data-volume-remove]");
    if (!button) return;
    const row = button.closest("[data-volume-row]");
    row.querySelector('input[name$="-DELETE"]').value = "on";
    for (const input of row.querySelectorAll("[required]")) input.required = false;
    row.hidden = true;
    updateCount();
    add.focus();
  });
}
