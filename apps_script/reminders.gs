/* Content reminders and archive notices (owner deploys; Claude never deploys).
 * Logic mirrors src/studio/content/queue.py and archive.py. Keep the constants in sync.
 * Script properties (set once by the owner): CONTENT_SHEET_ID, ROOT_FOLDER_ID, OWNER_EMAIL.
 * Writes: Gmail reminder + Drive notifications.json (read by the dashboard). Never deletes anything.
 */
var REMINDERS_VERSION = '2026.11.30-1';
var REMINDER_SLOT_IST = '10:00';      // keep in sync with queue.SLOT_TIME
var REMINDER_BEFORE_MS = 5 * 3600 * 1000;
var REMINDER_WINDOW_MS = 15 * 60 * 1000;
var ARCHIVE_AFTER_MS = 30 * 24 * 3600 * 1000;

function reminders_props_() { return PropertiesService.getScriptProperties(); }

function reminders_sendReminder_(row) {
  var owner = reminders_props_().getProperty('OWNER_EMAIL');
  if (!owner) throw new Error('OWNER_EMAIL is not set in script properties');
  MailApp.sendEmail(owner, 'Content slot in 5 hours: ' + row.title,
    'Your slot for ' + row.date + ' (' + REMINDER_SLOT_IST + ' IST) is in about 5 hours.\n\n' +
    'Title: ' + row.title + '\n\nOpen the dashboard to check the content and prepare resources in resource/' + row.date + '/.');
  reminders_notify_('Content slot in 5 hours: ' + row.title, 'reminder:' + row.date);
}

/* Append a notification to Drive notifications.json (the dashboard reads it). */
function reminders_notify_(text, key) {
  var root = DriveApp.getFolderById(reminders_props_().getProperty('ROOT_FOLDER_ID'));
  var it = root.getFilesByName('notifications.json');
  var list = [];
  var file = it.hasNext() ? it.next() : null;
  if (file) { try { list = JSON.parse(file.getBlob().getDataAsString()); } catch (e) { list = []; } }
  list.push({ text: text, key: key, at: new Date().toISOString() });
  list = list.slice(-200);
  if (file) file.setContent(JSON.stringify(list, null, 2));
  else root.createFile('notifications.json', JSON.stringify(list, null, 2), MimeType.PLAIN_TEXT);
}

/* Time-driven trigger, every 10 minutes. Sends each reminder once (keyed by date). */
function checkContentReminders() {
  var props = reminders_props_();
  var sheet = SpreadsheetApp.openById(props.getProperty('CONTENT_SHEET_ID')).getSheetByName('Content');
  var values = sheet.getDataRange().getValues();
  var now = new Date();
  for (var i = 1; i < values.length; i++) {
    var d = Utilities.formatDate(new Date(values[i][0]), 'Asia/Kolkata', 'yyyy-MM-dd');
    var title = String(values[i][1] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !title) continue;
    var slot = new Date(d + 'T' + REMINDER_SLOT_IST + ':00+05:30').getTime();
    var start = slot - REMINDER_BEFORE_MS;
    var t = now.getTime();
    var key = 'reminder:' + d;
    if (t >= start && t < start + REMINDER_WINDOW_MS && t < slot && !props.getProperty(key)) {
      reminders_sendReminder_({ date: d, title: title });
      props.setProperty(key, '1');
    }
  }
}

/* Archive notice: tell the owner once when a video is 30 days old. Deletion is only done by the dashboard. */
function checkArchiveNotices() {
  var props = reminders_props_();
  var root = DriveApp.getFolderById(props.getProperty('ROOT_FOLDER_ID'));
  var videos = root.getFoldersByName('videos');
  if (!videos.hasNext()) return;
  var files = videos.next().getFiles();
  var now = Date.now();
  while (files.hasNext()) {
    var f = files.next();
    var key = 'archive:' + f.getId();
    if (now - f.getDateCreated().getTime() >= ARCHIVE_AFTER_MS && !props.getProperty(key)) {
      MailApp.sendEmail(props.getProperty('OWNER_EMAIL'), 'Archive notice: ' + f.getName(),
        'This video is 30 days old. Open the dashboard to review or archive it.');
      reminders_notify_('Archive notice (30 days): ' + f.getName(), key);
      props.setProperty(key, '1');
    }
  }
}

/* Run once by the owner from the Apps Script editor to create the time triggers. */
function setupReminderTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === 'checkContentReminders' || fn === 'checkArchiveNotices') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkContentReminders').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('checkArchiveNotices').timeBased().everyDays(1).atHour(9).create();
}
