import assert from "node:assert/strict";

/** Actual scheduling components with synthetic HTTP only; never calendar providers. */
export function nativePanelScenarios({ open, click, fault, T, sched, V, V2, members, savedBody }) {
  const press = (f, label) =>
    f.page.evaluate((text) => {
      const button = [...document.querySelectorAll("button")].find((b) => b.textContent === text);
      if (!button || button.disabled) throw new Error(`Missing enabled button: ${text}`);
      button.click();
    }, label);
  const duration = (f, value) =>
    f.page.$eval(
      "#reschedule-duration",
      (input, v) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, v);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      value,
    );
  const changed = {
    ...sched,
    panelRevision: "reviewed-panel",
    durationMinutes: 60,
    status: "pending",
    version: V2,
  };
  return [
    [
      "native panel: successful reschedule accepts pending and closes the draft",
      async () => {
        const f = await open({ reschedule: true });
        await f.page.waitForSelector("#reschedule-duration");
        assert.match(
          await f.page.$eval('[role="dialog"]', (el) => el.textContent),
          /Every saved panel member will be rechecked/,
        );
        await duration(f, "60");
        await press(f, "Save new time in Lexy");
        await f.page.waitForSelector(T("fixture-native-saved"));
        assert.equal(await f.page.$('[role="dialog"]'), null);
        assert.equal(f.st.nativeWrites.length, 1);
        assert.equal(f.st.nativeWrites[0].status, "pending");
        assert.equal(f.st.nativeWrites[0].expectedVersion, V);
        assert.equal(f.st.nativeWrites[0].durationMinutes, 60);
        assert.deepEqual(f.st.olWrites, []);
        fault(f);
        return f;
      },
    ],
    ...[409, 503].map((status) => [
      `native panel: ${status} availability failure preserves the draft for reviewed retry`,
      async () => {
        const f = await open({ reschedule: true });
        f.st.nativePut = () => ({
          status,
          body: { error: "Panel availability could not be confirmed." },
        });
        await f.page.waitForSelector("#reschedule-duration");
        await duration(f, "60");
        await press(f, "Save new time in Lexy");
        await f.page.waitForSelector('[role="alert"]');
        assert.equal(await f.page.$eval("#reschedule-duration", (el) => el.value), "60");
        assert.equal(f.st.nativeWrites.length, 1);
        await press(f, "Review latest saved schedule");
        await f.page.waitForFunction(() =>
          [...document.querySelectorAll("button")].some(
            (b) => b.textContent === "Keep my draft and use this version",
          ),
        );
        await press(f, "Keep my draft and use this version");
        assert.equal(await f.page.$eval("#reschedule-duration", (el) => el.value), "60");
        f.st.nativePut = () => ({ body: changed });
        await press(f, "Save new time in Lexy");
        await f.page.waitForSelector(T("fixture-native-saved"));
        assert.equal(f.st.nativeWrites.length, 2);
        fault(f);
        return f;
      },
    ]),
    [
      "native panel: a lost committed response recovers by reading without another save",
      async () => {
        const f = await open({ reschedule: true });
        f.st.nativePut = () => {
          f.st.nativeStored = changed;
          return { status: 503, body: { error: "Lost response" } };
        };
        await f.page.waitForSelector("#reschedule-duration");
        await duration(f, "60");
        await press(f, "Save new time in Lexy");
        await f.page.waitForSelector('[role="alert"]');
        await press(f, "Review latest saved schedule");
        await f.page.waitForFunction(() =>
          [...document.querySelectorAll("button")].some(
            (b) => b.textContent === "Use this saved schedule",
          ),
        );
        await press(f, "Use this saved schedule");
        await f.page.waitForSelector(T("fixture-native-saved"));
        assert.equal(f.st.nativeWrites.length, 1);
        fault(f);
        return f;
      },
    ],
    [
      "native panel: directory failure and rejected save retain the selected panel",
      async () => {
        const f = await open({ outlook: true });
        await click(f, "button-open-panel-times");
        await f.page.waitForSelector(T("checkbox-panel-m1"));
        await click(f, "checkbox-panel-m1");
        await click(f, "checkbox-panel-m2");
        await click(f, "button-save-panel-current-time");
        await f.page.waitForFunction(() => document.body.textContent.includes("blocked"));
        assert.deepEqual(f.st.olPuts[0].userIds, ["m1", "m2"]);
        for (const id of ["m1", "m2"])
          assert.equal(await f.page.$eval(T(`checkbox-panel-${id}`), (el) => el.checked), true);
        f.st.mem = () => ({ status: 503, body: { error: "Unknown directory" } });
        await press(f, "Reload panel");
        await f.page.waitForFunction(() =>
          document.body.textContent.includes("directory could not be loaded"),
        );
        f.st.mem = () => ({ body: members() });
        await press(f, "Reload panel");
        await f.page.waitForSelector(T("checkbox-panel-m1"));
        for (const id of ["m1", "m2"])
          assert.equal(await f.page.$eval(T(`checkbox-panel-${id}`), (el) => el.checked), true);
        assert.equal(f.st.olPuts.length, 1, "directory recovery must not retry a save");
        fault(f);
        return f;
      },
    ],
    [
      "native panel: directory refresh during a save cannot hide an uncertain outcome",
      async () => {
        const f = await open({ outlook: true });
        await click(f, "button-open-panel-times");
        await f.page.waitForSelector(T("checkbox-panel-m1"));
        await click(f, "checkbox-panel-m1");
        let release;
        f.st.putGate = new Promise((resolve) => (release = resolve));
        f.st.panelPut = () => ({ status: 503, body: { error: "Lost response" } });
        await click(f, "button-save-panel-current-time");
        await f.page.waitForFunction(() => document.body.textContent.includes("Saving"));
        const before = f.st.memGets;
        await f.page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
        const deadline = Date.now() + 5000;
        while (f.st.memGets <= before && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(f.st.memGets > before, "directory must really refresh during the save");
        release();
        await f.page.waitForFunction(() =>
          document.body.textContent.includes("could not confirm the save"),
        );
        assert.equal(
          await f.page.$eval(T("button-save-panel-current-time"), (el) => el.disabled),
          true,
        );
        assert.equal(await f.page.$eval(T("checkbox-panel-m1"), (el) => el.checked), true);
        await press(f, "Reload saved panel");
        await f.page.waitForFunction(
          () => !document.querySelector('[data-testid="button-save-panel-current-time"]').disabled,
        );
        assert.equal(f.st.olPuts.length, 1);
        fault(f);
        return f;
      },
    ],
    [
      "native panel: lost panel-save response recovers its receipt and prevents a stale retry",
      async () => {
        const f = await open({ outlook: true });
        f.st.panelPut = (body) => {
          f.st.olCurrent = savedBody({
            version: V2,
            provider: "outlook",
            scheduledAt: body.scheduledAt,
            bufferMinutes: body.bufferMinutes,
            members: [{ id: "m1", name: "Ana" }],
          });
          return { status: 503, body: { error: "Lost response" } };
        };
        await click(f, "button-open-panel-times");
        await f.page.waitForSelector(T("checkbox-panel-m1"));
        await click(f, "checkbox-panel-m1");
        await click(f, "button-save-panel-current-time");
        await f.page.waitForFunction(() =>
          document.body.textContent.includes("could not confirm the save"),
        );
        assert.equal(
          await f.page.$eval(T("button-save-panel-current-time"), (el) => el.disabled),
          true,
        );
        await press(f, "Reload saved panel");
        await f.page.waitForFunction(() =>
          document.body.textContent.includes("different schedule revision"),
        );
        assert.equal(
          await f.page.$eval(T("button-save-panel-current-time"), (el) => el.disabled),
          true,
        );
        assert.equal(f.st.olPuts.length, 1);
        fault(f);
        return f;
      },
    ],
  ];
}
