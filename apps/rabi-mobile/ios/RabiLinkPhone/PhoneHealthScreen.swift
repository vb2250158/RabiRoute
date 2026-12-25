import HealthKit
import SwiftUI

/// HealthKit owns the history. Only the selected day's display values live in this session.
@MainActor
final class PhoneHealthSession: ObservableObject {
    fileprivate struct Reading: Identifiable {
        let id: String
        let value: String
        let detail: String
        let date: Date?

        init(_ label: String, _ value: String, detail: String = "", date: Date? = nil) {
            id = label
            self.value = value
            self.detail = detail
            self.date = date
        }

        init(_ label: String, failure: Error) {
            switch (failure as? HKError)?.code {
            case .errorNoData: self.init(label, "暂无可读记录")
            case .errorDatabaseInaccessible: self.init(label, "请解锁后重试")
            default: self.init(label, "读取失败，请重试")
            }
        }
    }

    let available = HKHealthStore.isHealthDataAvailable()
    @Published fileprivate(set) var busy = false
    @Published fileprivate var readings: [Reading] = []
    @Published fileprivate(set) var error: String?
    @Published private(set) var lastSampleAt: Date?
    private lazy var store = HKHealthStore()
    private var pending: Task<Void, Never>?

    func reset() {
        clearDisplay()
        lastSampleAt = nil
    }

    fileprivate func clearDisplay() {
        pending?.cancel()
        pending = nil
        busy = false
        readings = []
        error = nil
    }

    fileprivate func read(day: Date) {
        guard available, !busy else { return }
        clearDisplay()
        busy = true
        pending = Task { [weak self] in
            guard let self, !Task.isCancelled else { return }
            defer {
                if !Task.isCancelled {
                    busy = false
                    pending = nil
                }
            }
            let types: Set<HKObjectType> = [
                HKQuantityType(.stepCount), HKQuantityType(.heartRate), HKCategoryType(.sleepAnalysis)
            ]
            do {
                // Completing the sheet does not prove access to any individual type.
                try await store.requestAuthorization(toShare: [], read: types)
            } catch {
                if !Task.isCancelled { self.error = "无法请求读取权限。请检查「健康」中的 App 访问权限后重试。" }
                return
            }
            guard !Task.isCancelled else { return }
            guard let window = Calendar.current.dateInterval(of: .day, for: day),
                  window.start < Date() else {
                error = "请选择今天或更早的日期。"
                return
            }
            let range = DateInterval(start: window.start, end: min(window.end, Date()))
            async let steps = readSteps(range)
            async let pulse = readHeartRate(range)
            async let sleep = readSleep(range)
            let results = await [steps, pulse, sleep]
            guard !Task.isCancelled else { return }
            readings = results
            if let latest = results.compactMap(\.date).max() {
                lastSampleAt = max(lastSampleAt ?? latest, latest)
            }
        }
    }

    private func readSteps(_ range: DateInterval) async -> Reading {
        let type = HKQuantityType(.stepCount)
        let predicate = HKQuery.predicateForSamples(withStart: range.start, end: range.end,
                                                    options: [.strictStartDate, .strictEndDate])
        let samples = HKSamplePredicate.quantitySample(type: type, predicate: predicate)
        do {
            let total = try await HKStatisticsQueryDescriptor(predicate: samples, options: .cumulativeSum).result(for: store)
            guard let steps = total?.sumQuantity()?.doubleValue(for: .count()) else {
                return Reading("步数", "暂无可读记录")
            }
            let newest = HKSampleQueryDescriptor(predicates: [samples],
                                                  sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)], limit: 1)
            let latest = try? await newest.result(for: store).first?.endDate
            return Reading("步数", "\(Int(steps.rounded())) 步", detail: "当天累计", date: latest)
        } catch {
            return Reading("步数", failure: error)
        }
    }

    private func readHeartRate(_ range: DateInterval) async -> Reading {
        let predicate = HKQuery.predicateForSamples(withStart: range.start, end: range.end,
                                                    options: [.strictStartDate, .strictEndDate])
        let samples = HKSamplePredicate.quantitySample(type: HKQuantityType(.heartRate), predicate: predicate)
        let query = HKSampleQueryDescriptor(predicates: [samples],
                                            sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)], limit: 1)
        do {
            guard let sample = try await query.result(for: store).first else {
                return Reading("心率", "暂无可读记录")
            }
            let rate = sample.quantity.doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
            return Reading("心率", "\(Int(rate.rounded())) 次/分",
                           detail: "最近一次 · \(sample.sourceRevision.source.name)", date: sample.endDate)
        } catch {
            return Reading("心率", failure: error)
        }
    }

    private func readSleep(_ range: DateInterval) async -> Reading {
        let predicate = HKQuery.predicateForSamples(withStart: range.start, end: range.end)
        let samples = HKSamplePredicate.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: predicate)
        let query = HKSampleQueryDescriptor(predicates: [samples],
                                            sortDescriptors: [SortDescriptor(\.startDate)], limit: nil)
        do {
            let records = try await query.result(for: store)
            // The watch and phone can describe the same sleep interval. Count their union once.
            var coveredUntil = range.start
            var duration: TimeInterval = 0
            var latest: Date?
            for sample in records {
                guard let stage = HKCategoryValueSleepAnalysis(rawValue: sample.value),
                      HKCategoryValueSleepAnalysis.allAsleepValues.contains(stage) else { continue }
                let start = max(coveredUntil, sample.startDate)
                let end = min(range.end, sample.endDate)
                guard end > start else { continue }
                duration += end.timeIntervalSince(start)
                coveredUntil = end
                if sample.endDate <= range.end { latest = max(latest ?? sample.endDate, sample.endDate) }
            }
            guard duration > 0 else { return Reading("睡眠", "暂无可读记录") }
            let minutes = Int(duration / 60)
            let value = minutes == 0 ? "不足 1 分钟" : "\(minutes / 60) 小时 \(minutes % 60) 分钟"
            return Reading("睡眠", value, detail: "仅计当天睡着的时段，重叠部分只算一次", date: latest)
        } catch {
            return Reading("睡眠", failure: error)
        }
    }
}

@MainActor
struct PhoneHealthScreen: View {
    @ObservedObject private var health: PhoneHealthSession
    @Environment(\.scenePhase) private var phase
    @State private var day = Date()

    init(model: PhoneConnectionModel) {
        _health = ObservedObject(wrappedValue: model.health)
    }

    var body: some View {
        Form {
            Section {
                Label("Apple 健康", systemImage: "heart.text.square")
                    .font(.headline)
                    .foregroundStyle(PhoneTheme.heading)
                if health.available {
                    DatePicker("记录日期", selection: $day, in: ...Date(), displayedComponents: .date)
                        .disabled(health.busy)
                        .onChange(of: day) { _ in health.clearDisplay() }
                    if health.busy {
                        HStack {
                            ProgressView()
                            Text("正在读取健康记录…")
                            Spacer()
                            Button("取消") { health.clearDisplay() }
                        }
                    } else {
                        Button(health.readings.isEmpty ? "授权并读取" : "重新读取") { health.read(day: day) }
                            .accessibilityIdentifier("readHealth")
                    }
                    if let error = health.error { Text(error).foregroundStyle(PhoneTheme.muted) }
                } else {
                    Text("这台设备无法使用 Apple 健康。").foregroundStyle(PhoneTheme.muted)
                }
            } footer: {
                Text("由你选择允许读取的步数、心率和睡眠。数据仅在本机展示，离开页面即清除。")
            }
            .listRowBackground(PhoneTheme.surface)
            if !health.readings.isEmpty {
                Section {
                    ForEach(health.readings) { item in
                        VStack(alignment: .leading, spacing: PhoneLayout.snugSpace) {
                            LabeledContent(item.id, value: item.value)
                            if !item.detail.isEmpty {
                                Text(item.detail).font(.subheadline).foregroundStyle(PhoneTheme.muted)
                            }
                            if let date = item.date {
                                Text(date, style: .time).font(.caption).foregroundStyle(PhoneTheme.muted)
                            }
                        }
                    }
                } header: {
                    Text("当天记录")
                } footer: {
                    Text("若看不到记录，请检查「健康」中当天是否有数据，以及是否允许 RabiLink 读取相应项目。")
                }
                .listRowBackground(PhoneTheme.surface)
            }
        }
        .privacySensitive()
        .navigationTitle("健康记录")
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .tint(PhoneTheme.accent)
        .onChange(of: phase) { value in
            if value == .background { health.clearDisplay() }
        }
        .onDisappear { health.clearDisplay() }
    }
}
