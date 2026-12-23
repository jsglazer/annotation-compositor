/**
 * Make the Groups panel the view a freshly opened PDF tab starts on.
 *
 * Zotero's `pinnedPane` pref only covers the library tab: `<item-details>`
 * reads it when `tabType === "library"` and nowhere else. A reader tab instead
 * inherits the pin of the reader tab shown before it, so the first PDF opened
 * in a session has nothing to inherit and lands on Info.
 */

/** The slice of Zotero's `<item-details>` element used here. */
export interface PinnableDetails {
  readonly tabType: string | null;
  pinnedPane: string | null;
}

export class DefaultPane {
  /** Tabs already handled, so unpinning by hand sticks for that tab. */
  private readonly seen = new WeakSet<PinnableDetails>();

  /**
   * Pin `paneID` in `details` the first time that tab shows an item. Call it
   * from the section's item-change hook: Zotero runs that before it chooses
   * which pane to scroll to, so the same render already opens on the panel.
   * Returns whether it pinned.
   */
  pinOnFirstOpen(details: PinnableDetails | null, paneID: string): boolean {
    if (details === null || details.tabType === "library" || this.seen.has(details)) {
      return false;
    }
    this.seen.add(details);
    // A pin the tab already has (inherited, or chosen by the user) wins.
    if (details.pinnedPane) {
      return false;
    }
    details.pinnedPane = paneID;
    return true;
  }
}
