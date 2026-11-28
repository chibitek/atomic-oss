// Read-only access to the person's Apple data on this Mac (Calendar,
// Reminders, Contacts, iCloud Drive) behind a line-delimited JSON protocol on
// stdin/stdout, like intelligence-helper.swift. Nothing here writes to Apple
// data. Requests are answered one at a time, in order:
//   {"id","op":"status"}                                  each family's permission, never prompts
//   {"id","op":"request","family"}                        asks macOS for one family (the only op that prompts)
//   {"id","op":"events","from","to","calendar"?,"max"?}   calendar events in a window (ISO 8601)
//   {"id","op":"reminders","list"?,"completed"?,"max"?}   reminders, open ones unless completed is true
//   {"id","op":"contacts","query","max"?}                 contacts by name or email address
//   {"id","op":"driveList","path"?}                       one iCloud Drive folder
//   {"id","op":"driveRead","path","maxBytes"?}            one iCloud Drive file's text
// Every reply line carries the request id; a failure is {"id","error"}.
import Contacts
import EventKit
import Foundation

let output = FileHandle.standardOutput

func send(_ object: [String: Any]) {
  guard var data = try? JSONSerialization.data(withJSONObject: object, options: []) else { return }
  data.append(0x0A)
  output.write(data)
}

struct Failure: Error {
  let code: String
}

let events = EKEventStore()
let contacts = CNContactStore()
let driveRoot = URL(fileURLWithPath: NSHomeDirectory())
  .appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs", isDirectory: true)
  .resolvingSymlinksInPath()

// MARK: permissions

func eventStatus(_ type: EKEntityType) -> String {
  switch EKEventStore.authorizationStatus(for: type) {
  case .notDetermined: return "notDetermined"
  case .restricted: return "restricted"
  case .denied: return "denied"
  case .writeOnly: return "writeOnly"
  case .fullAccess: return "authorized"
  @unknown default: return "unknown"
  }
}

func contactsStatus() -> String {
  switch CNContactStore.authorizationStatus(for: .contacts) {
  case .notDetermined: return "notDetermined"
  case .restricted: return "restricted"
  case .denied: return "denied"
  case .authorized: return "authorized"
  case .limited: return "authorized"
  @unknown default: return "unknown"
  }
}

/// iCloud Drive has no permission API: the folder either lists or it does
/// not (macOS 15 and later ask the first time it is read).
func driveStatus() -> String {
  guard FileManager.default.fileExists(atPath: driveRoot.path) else { return "unavailable" }
  return (try? FileManager.default.contentsOfDirectory(atPath: driveRoot.path)) != nil ? "authorized" : "denied"
}

func status(_ family: String) -> String {
  switch family {
  case "appleCalendar": return eventStatus(.event)
  case "appleReminders": return eventStatus(.reminder)
  case "appleContacts": return contactsStatus()
  case "icloudDrive": return driveStatus()
  default: return "unknown"
  }
}

let families = ["appleCalendar", "appleReminders", "appleContacts", "icloudDrive"]

/// Waits for a completion-handler API. The handlers run on a framework queue,
/// never the main one this loop is on.
func wait(_ start: (@escaping @Sendable (Bool) -> Void) -> Void) -> Bool {
  let done = DispatchSemaphore(value: 0)
  final class Box: @unchecked Sendable { var value = false }
  let box = Box()
  start { granted in
    box.value = granted
    done.signal()
  }
  done.wait()
  return box.value
}

func request(_ family: String) throws -> [String: Any] {
  switch family {
  case "appleCalendar":
    _ = wait { done in events.requestFullAccessToEvents { granted, _ in done(granted) } }
  case "appleReminders":
    _ = wait { done in events.requestFullAccessToReminders { granted, _ in done(granted) } }
  case "appleContacts":
    _ = wait { done in contacts.requestAccess(for: .contacts) { granted, _ in done(granted) } }
  case "icloudDrive":
    break  // reading the folder is what asks
  default:
    throw Failure(code: "unknown-family")
  }
  let now = status(family)
  return ["granted": now == "authorized", "status": now]
}

func requireAuthorized(_ family: String) throws {
  let now = status(family)
  if now != "authorized" { throw Failure(code: now == "unavailable" ? "unavailable" : "not-authorized") }
}

// MARK: reading

let iso: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime]
  return formatter
}()
let isoFractional: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return formatter
}()

func date(_ value: Any?) throws -> Date {
  guard let text = value as? String, let parsed = iso.date(from: text) ?? isoFractional.date(from: text) else {
    throw Failure(code: "bad-date")
  }
  return parsed
}

func limit(_ value: Any?, _ fallback: Int, _ most: Int) -> Int {
  min(max((value as? Int) ?? fallback, 1), most)
}

func clipped(_ text: String?, _ most: Int) -> String? {
  guard let text, !text.isEmpty else { return nil }
  return text.count <= most ? text : String(text.prefix(most)) + "…"
}

func compact(_ object: [String: Any?]) -> [String: Any] {
  object.compactMapValues { $0 }
}

func listEvents(_ req: [String: Any]) throws -> [String: Any] {
  try requireAuthorized("appleCalendar")
  let from = try date(req["from"])
  let to = try date(req["to"])
  guard to > from else { throw Failure(code: "bad-window") }
  var calendars = events.calendars(for: .event)
  if let wanted = req["calendar"] as? String, !wanted.isEmpty {
    calendars = calendars.filter { $0.title.caseInsensitiveCompare(wanted) == .orderedSame || $0.calendarIdentifier == wanted }
    if calendars.isEmpty { throw Failure(code: "no-such-calendar") }
  }
  let found = events.events(matching: events.predicateForEvents(withStart: from, end: to, calendars: calendars))
    .sorted { $0.startDate < $1.startDate }
  let max = limit(req["max"], 25, 100)
  return [
    "events": found.prefix(max).map { event in
      compact([
        "title": event.title ?? "",
        "start": iso.string(from: event.startDate),
        "end": iso.string(from: event.endDate),
        "allDay": event.isAllDay,
        "calendar": event.calendar?.title,
        "location": clipped(event.location, 500),
        "notes": clipped(event.notes, 2_000),
        "url": event.url?.absoluteString,
        "attendees": event.attendees.map { $0.count },
      ])
    },
    "truncated": found.count > max,
  ]
}

func listReminders(_ req: [String: Any]) throws -> [String: Any] {
  try requireAuthorized("appleReminders")
  var lists = events.calendars(for: .reminder)
  let allLists = lists.map(\.title)
  if let wanted = req["list"] as? String, !wanted.isEmpty {
    lists = lists.filter { $0.title.caseInsensitiveCompare(wanted) == .orderedSame || $0.calendarIdentifier == wanted }
    if lists.isEmpty { throw Failure(code: "no-such-list") }
  }
  let completed = req["completed"] as? Bool ?? false
  let predicate = completed
    ? events.predicateForCompletedReminders(withCompletionDateStarting: nil, ending: nil, calendars: lists)
    : events.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: lists)
  final class Box: @unchecked Sendable { var value: [EKReminder] = [] }
  let box = Box()
  let done = DispatchSemaphore(value: 0)
  events.fetchReminders(matching: predicate) { found in
    box.value = found ?? []
    done.signal()
  }
  done.wait()
  let max = limit(req["max"], 50, 200)
  let due = { (reminder: EKReminder) in reminder.dueDateComponents.flatMap { Calendar.current.date(from: $0) } }
  let sorted = box.value.sorted { (due($0) ?? .distantFuture) < (due($1) ?? .distantFuture) }
  return [
    "lists": allLists,
    "reminders": sorted.prefix(max).map { reminder in
      compact([
        "title": reminder.title ?? "",
        "list": reminder.calendar?.title,
        "due": due(reminder).map { iso.string(from: $0) },
        "priority": reminder.priority == 0 ? nil : reminder.priority,
        "completed": reminder.isCompleted,
        "completedAt": reminder.completionDate.map { iso.string(from: $0) },
        "notes": clipped(reminder.notes, 2_000),
        "url": reminder.url?.absoluteString,
      ])
    },
    "truncated": sorted.count > max,
  ]
}

func searchContacts(_ req: [String: Any]) throws -> [String: Any] {
  try requireAuthorized("appleContacts")
  guard let query = (req["query"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !query.isEmpty else {
    throw Failure(code: "bad-query")
  }
  let keys: [CNKeyDescriptor] = [
    CNContactGivenNameKey, CNContactFamilyNameKey, CNContactOrganizationNameKey, CNContactJobTitleKey,
    CNContactEmailAddressesKey, CNContactPhoneNumbersKey, CNContactIdentifierKey,
  ] as [CNKeyDescriptor]
  let predicate = query.contains("@")
    ? CNContact.predicateForContacts(matchingEmailAddress: query)
    : CNContact.predicateForContacts(matchingName: query)
  let found = try contacts.unifiedContacts(matching: predicate, keysToFetch: keys)
  let max = limit(req["max"], 10, 50)
  return [
    "contacts": found.prefix(max).map { contact in
      compact([
        "id": contact.identifier,
        "name": [contact.givenName, contact.familyName].filter { !$0.isEmpty }.joined(separator: " "),
        "organization": contact.organizationName.isEmpty ? nil : contact.organizationName,
        "jobTitle": contact.jobTitle.isEmpty ? nil : contact.jobTitle,
        "emails": contact.emailAddresses.map { $0.value as String },
        "phones": contact.phoneNumbers.map { $0.value.stringValue },
      ])
    },
    "truncated": found.count > max,
  ]
}

/// A path inside iCloud Drive, or a failure: no `..`, no absolute paths,
/// and nothing a symlink leads outside the folder.
func drivePath(_ value: Any?) throws -> URL {
  let relative = (value as? String ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  if relative.split(separator: "/").contains(where: { $0 == ".." }) { throw Failure(code: "bad-path") }
  let url = (relative.isEmpty ? driveRoot : driveRoot.appendingPathComponent(relative)).resolvingSymlinksInPath()
  guard url.path == driveRoot.path || url.path.hasPrefix(driveRoot.path + "/") else { throw Failure(code: "bad-path") }
  return url
}

func relativePath(_ url: URL) -> String {
  String(url.path.dropFirst(driveRoot.path.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
}

let driveKeys: Set<URLResourceKey> = [
  .isDirectoryKey, .fileSizeKey, .contentModificationDateKey, .ubiquitousItemDownloadingStatusKey,
]

func downloaded(_ values: URLResourceValues) -> Bool {
  guard let state = values.ubiquitousItemDownloadingStatus else { return true }
  return state == .current || state == .downloaded
}

func driveList(_ req: [String: Any]) throws -> [String: Any] {
  try requireAuthorized("icloudDrive")
  let folder = try drivePath(req["path"])
  guard (try? folder.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else { throw Failure(code: "not-a-folder") }
  let items = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(driveKeys), options: [.skipsHiddenFiles])
  let max = 500
  let rows: [[String: Any]] = items.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
    .prefix(max).map { url in
      let values = try? url.resourceValues(forKeys: driveKeys)
      let folder = values?.isDirectory == true
      return compact([
        "name": url.lastPathComponent,
        "path": relativePath(url),
        "kind": folder ? "folder" : "file",
        "size": folder ? nil : values?.fileSize,
        "modified": values?.contentModificationDate.map { iso.string(from: $0) },
        "downloaded": folder ? nil : values.map(downloaded),
      ])
    }
  return ["path": relativePath(folder), "items": rows, "truncated": items.count > max]
}

func driveRead(_ req: [String: Any]) throws -> [String: Any] {
  try requireAuthorized("icloudDrive")
  let file = try drivePath(req["path"])
  let values = try file.resourceValues(forKeys: driveKeys)
  if values.isDirectory == true { throw Failure(code: "not-a-file") }
  var reply: [String: Any] = compact([
    "name": file.lastPathComponent,
    "path": relativePath(file),
    "size": values.fileSize,
    "modified": values.contentModificationDate.map { iso.string(from: $0) },
  ])
  // Reading a file that lives only in iCloud would download it; say so instead.
  guard downloaded(values) else {
    reply["downloaded"] = false
    return reply
  }
  let maxBytes = limit(req["maxBytes"], 200_000, 1_000_000)
  let handle = try FileHandle(forReadingFrom: file)
  defer { try? handle.close() }
  let data = try handle.read(upToCount: maxBytes) ?? Data()
  if data.contains(0) { reply["binary"] = true; return reply }
  guard let text = String(data: data, encoding: .utf8) else { reply["binary"] = true; return reply }
  reply["text"] = text
  reply["truncated"] = (values.fileSize ?? 0) > data.count
  return reply
}

// MARK: loop

func handle(_ req: [String: Any]) throws -> [String: Any] {
  switch req["op"] as? String {
  case "status": return ["families": Dictionary(uniqueKeysWithValues: families.map { ($0, status($0)) })]
  case "request": return try request(req["family"] as? String ?? "")
  case "events": return try listEvents(req)
  case "reminders": return try listReminders(req)
  case "contacts": return try searchContacts(req)
  case "driveList": return try driveList(req)
  case "driveRead": return try driveRead(req)
  default: throw Failure(code: "unknown-op")
  }
}

while let line = readLine(strippingNewline: true) {
  guard let data = line.data(using: .utf8),
        let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
        let id = req["id"] as? String else {
    send(["id": NSNull(), "error": "bad-request"])
    continue
  }
  do {
    var reply = try handle(req)
    reply["id"] = id
    send(reply)
  } catch let failure as Failure {
    send(["id": id, "error": failure.code])
  } catch {
    let code = (error as NSError).domain == NSCocoaErrorDomain && (error as NSError).code == NSFileReadNoPermissionError
      ? "not-authorized" : "failed"
    send(["id": id, "error": code])
  }
}
