# Choose a Basic home

**Salesforce Cockpits** brings the Engineering, FDE and Sales Views together in the Salesforce internal marketplace. Install it alongside **GUS** for Engineering and **Salesforce** for Sales. The **Salesforce Essentials** bundle can install all three plugins together. FDE uses its own Builder Console connection.

Each View can open its own home in Basic. With the GUS plugin installed, the Engineering View opens **Engineering home** with your current sprint assignments, progress, and related work. Choose **Open sprints in GUS** under the **Canvas controls** gear to browse sprints, including when you have no current assignments.

Engineering home uses its narrow layout below 940 px, including while you drag the divider next to the side panel. The default narrow layout stacks the cards in a single column. The wide and narrow layouts keep their own saved card positions and zoom.

The Sales View opens **Today** with your pipeline, opportunities that need attention, and one agenda for Google Calendar and Salesforce meetings. Click a meeting to see its details and any available join or calendar links. Salesforce meetings have a **Salesforce** label and link to the original record. Pick a day or select **Now** to jump to the current time. **Upcoming closes** appears below **Opportunities** and shows open deals due to close in the next seven days. Use **Salesforce org** to choose the connection and **Sales record scope** to choose which records to show.

Engineering, Sales, Support, and Operations share the same cockpit controls. Support opens **My queue** with your cases and escalations. Operations opens **Overview** with schedules, upcoming runs, and the Inbox review queue. Each home is available when its plugin is installed. A plugin’s Basic home uses the connection selected for the View, including when it opens beside a conversation.

The default Advanced sidebars for Engineering, Sales, FDE, Support, and Operations include **Agents**. To add it to a customized View, open **Customize view → Advanced** and select **+** next to **Agents**.

Every cockpit shows your primary Google Calendar in **Today’s agenda**. Select a day in the week strip, use the arrows to browse weeks, or choose **Today** to return. All-day events sit above the hourly timeline. Timed meetings show their duration, with simultaneous meetings side by side. A line marks the current time on today’s timeline. Select a meeting to read its full title and time.

**Authorize Google Calendar** opens the read-only consent for the direct Zana Google Connector. If Salesforce Workspace Calendar is installed, you can choose **Salesforce Workspace** under **Calendar source** to use your Google Workspace connection from Salesforce Internal Connectors. Your selected source is shared across Views.

Use **Select** (arrow) beside the **Canvas controls** gear to interact with cards and scroll their contents on a plain canvas. Switch to **Hand** to show the dotted grid and reveal move and resize grips. Hover near the center of a card’s top or bottom edge to reveal its height grip, or drag a bottom corner to change both width and height. Use the move grip to reposition the card. Drag the background or the cockpit header to pan. In **Hand** mode you can also drag the body of a card. Swipe sideways on your trackpad or hold **Shift** while scrolling to move horizontally. When the canvas has focus, use the arrow keys to pan. **Cmd** on macOS or **Ctrl** also lets you drag over a card in either mode. Click a grip or press Enter on a focused grip to arrange cards with move, size, and layer controls.

Pinch on a trackpad or hold **Cmd** or **Ctrl** and scroll over a card to zoom around the pointer. The **−**, percentage, **+**, and **Fit** controls appear automatically. Choose **Fit** to frame the cockpit and hide them again. While the gear is open, they stay visible alongside **Undo**, **Cards**, and **Reset layout**. Click the percentage to return to **100%** and keep your arrangement. In FDE, the header zooms and moves with the cards. The toolbar stays in reach.

**Fit** brings all visible cards into view and aligns them with the top left of the canvas. Click **Fit** again to restore the previous zoom and position. Drag the canvas or change the zoom to leave Fit. **Undo** reverses layout changes and **Reset layout** restores the defaults. Each View remembers its positions, sizes, and zoom on this device, with a separate layout for narrow windows. The agenda switches to a meeting list when its card has less room.

Under the gear, use **Cards** to hide or restore cards. Each View remembers which cards are visible across both pane widths. Hidden cards keep their saved positions and sizes.

## Customize the sidebar and home page

Open the View switcher in the desktop title bar or the mobile navigation menu and choose **Customize view**. **Sidebar** and **Available to add** appear side by side when there’s room.

Drag an item from **Available to add** to the spot you want in **Sidebar**. The blue line marks where it will land. Drop it in the dashed area to put it last, or drag a sidebar item back to **Available to add** to remove it. You can also use **+** and **−**.

In **Advanced**, search by item name or source. A lock marks **New Chat** and the current **Home** page. You can move both, but they must stay on the Advanced sidebar.

Expand **Bots** to see or change the bots pinned to this View. The row shows the current pin count. You can search, pin, unpin, or reorder bots, then collapse the row. If **Bots** is under **Available to add**, expanding it keeps it off the sidebar. **Edit pinned bots** opens these controls directly. Basic and Advanced share the same pins for this View.

To add a page to **Basic**, first add it in **Advanced**. Switch to **Basic** and drag the page into the sidebar. Choose the landing page under **Basic home**.

Use the six-dot handles to reorder sidebar items or pinned bots. With a handle focused, press **Space** to pick up the item, use the arrow keys to move it, then press **Space** to drop or **Escape** to cancel. You can also use the up and down buttons on each row. Choose **Save view** to keep your changes.

## Navigate in Basic

To open a plugin page outside your current View, choose **More → Open plugin** in Advanced, or select the **Open plugin** icon at the bottom of the Basic sidebar. Search by plugin or page name. On desktop, selecting a result opens a temporary tab beside the View switcher. Use the arrow keys and **Enter** to open a result, or **Escape** to close the launcher.

In Basic, a conversation card that links to a plugin’s project tab, such as **Open in Studio**, opens that page in a temporary tab. If the tab already has its own window, Zana brings it forward.

On desktop, collapse the sidebar to give the current page more room. **Search everything** stays at the top. Drag any row or section heading below it, including **New chat**, **Needs you**, **Files**, **Zana**, View pages, **Bots** and **Conversations**. You can also use the move controls in **Customize view → Basic**. Each View keeps its own order. Moving a section keeps its contents together. Recent replies appear as plain text in both lists.

In Basic or Advanced, select anywhere on the **Zana** card to return to your super agent’s conversation. The card spans the width of the sidebar, with an arrow on the right. A dot and status on the card show when that conversation or a background job it started is **Working**, **Needs review** or has an **Unread** reply. In Basic, **New chat** starts below Search everything until you move it. It starts a separate conversation. **Zana Helper** is available under **Bots** for help using the app.

Bot conversations use the bot’s configured project and machine. The composer hides the location selector in those conversations.

New chats and empty conversations share the grid background until you send the first message.

Opening **Settings** from Basic temporarily shows the full navigation. Choose **Back to app** to return to Basic on a supported page.

### Find a conversation or result

Search, Needs you and Files open in the sidebar. You can keep reading the conversation, edit your draft or use the right panel while browsing results. Choose **Back to conversations** or press **Escape** inside the sidebar to return to your list.

- **Search everything** (Cmd+K on Mac, Ctrl+K on Windows or Linux) searches teammates, saved messages, conversation titles, Project names and recently opened files. Choose a message to jump to it, including in archived conversations. Use the arrow keys and Enter to open a result. Escape closes search.
- **Needs you** lists active conversations waiting for input or message review. Open a result to review the request in its original conversation. Opening the list makes no decisions.
- **Files** reopens recently previewed files in their original chat. It checks the 100 most recently active conversations and shows up to 50 matches on this device. For other files, use the conversation’s panel or the bot’s Files tab.
- To filter the sidebar in place, use the search icon beside **Conversations**. Select an active filter label to clear the filters. Your layout and sort order stay the same.

A Project window limits results to that Project. Recent conversations can include chats in registered remote Projects. Times and short reply previews help you pick up where you left off.

### Work with a teammate

Select a bot, then its name above the chat to see **Activity**, **Files** or **Memory**. Activity includes routines and recent work. On desktop, **Make recurring** and **Ask a teammate** prepare editable requests in an empty bot composer. Choose the teammate just above the message box. Press **Escape** to cancel the selection, or add the information to share before sending. A teammate receives a separate request through the bot messaging tools. Nothing is shared just by choosing a name.

The provider icon opens the model picker. Use the sliders beside Send to review permissions, mode and thinking effort. When the provider and model offer Fast, choose **Speed → Fast** to speed up generation for the next turn. Fast can cost more. A lightning bolt marks the selection. The thread keeps that speed for follow-ups until you choose **Standard**. New threads start at the default speed.

Basic Home currently shows the widget board only if you enabled it previously. If you choose **Hide widgets**, your saved widgets and layout are kept.
