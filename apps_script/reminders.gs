/* Content reminders and archive notices (owner deploys; Claude never deploys).
 * Logic mirrors src/studio/content/queue.py and archive.py. Keep the constants in sync.
 * Script properties (set once by the owner): CONTENT_SHEET_ID, ROOT_FOLDER_ID, OWNER_EMAIL.
 * Writes: Gmail reminder + Drive notifications.json (read by the dashboard). Never deletes anything.
 */
var REMINDERS_VERSION = '2026.11.30-2';
// Slot time, hours before and the email now come from the dashboard (Drive settings.json: reminder_slot,
// reminder_hours_before, owner_email). These are the fallbacks when the file or a value is missing.
var REMINDER_SLOT_IST = '10:00';      // keep in sync with queue.SLOT_TIME and settings.DEFAULTS
var REMINDER_HOURS_BEFORE = 5;
var REMINDER_WINDOW_MS = 15 * 60 * 1000;
var ARCHIVE_AFTER_MS = 30 * 24 * 3600 * 1000;

function reminders_props_() { return PropertiesService.getScriptProperties(); }

/* Settings the owner changes in the dashboard. Invalid or missing values fall back to the defaults above. */
function reminders_settings_() {
  var cfg = { slot: REMINDER_SLOT_IST, hours: REMINDER_HOURS_BEFORE, email: '' };
  try {
    var root = DriveApp.getFolderById(reminders_props_().getProperty('ROOT_FOLDER_ID'));
    var it = root.getFilesByName('settings.json');
    if (it.hasNext()) {
      var j = JSON.parse(it.next().getBlob().getDataAsString());
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(j.reminder_slot)) cfg.slot = j.reminder_slot;
      if (typeof j.reminder_hours_before === 'number' && j.reminder_hours_before >= 1 && j.reminder_hours_before <= 24) cfg.hours = Math.floor(j.reminder_hours_before);
      if (typeof j.owner_email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(j.owner_email)) cfg.email = j.owner_email;
    }
  } catch (e) { /* keep the fallbacks */ }
  if (!cfg.email) cfg.email = reminders_props_().getProperty('OWNER_EMAIL') || '';
  return cfg;
}

function reminders_sendReminder_(row, cfg) {
  var owner = cfg.email;
  if (!owner) throw new Error('No owner email: set it in the dashboard Settings or in script property OWNER_EMAIL');
  MailApp.sendEmail(owner, 'Content slot in ' + cfg.hours + ' hours: ' + row.title,
    'Your slot for ' + row.date + ' (' + cfg.slot + ' IST) is in about ' + cfg.hours + ' hours.\n\n' +
    'Title: ' + row.title + '\n\nOpen the dashboard to check the content and prepare resources in resource/' + row.date + '/.');
  reminders_notify_('Content slot in ' + cfg.hours + ' hours: ' + row.title, 'reminder:' + row.date);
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
  var cfg = reminders_settings_();
  for (var i = 1; i < values.length; i++) {
    var d = Utilities.formatDate(new Date(values[i][0]), 'Asia/Kolkata', 'yyyy-MM-dd');
    var title = String(values[i][1] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !title) continue;
    var slot = new Date(d + 'T' + cfg.slot + ':00+05:30').getTime();
    var start = slot - cfg.hours * 3600 * 1000;
    var t = now.getTime();
    var key = 'reminder:' + d;
    if (t >= start && t < start + REMINDER_WINDOW_MS && t < slot && !props.getProperty(key)) {
      reminders_sendReminder_({ date: d, title: title }, cfg);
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
      MailApp.sendEmail(reminders_settings_().email, 'Archive notice: ' + f.getName(),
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
