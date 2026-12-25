@preconcurrency import CoreLocation
import Foundation

@MainActor
final class PhoneLocationAccess: NSObject, @preconcurrency CLLocationManagerDelegate {
    private struct Sample {
        let location: CLLocation
        let permission: LocationPermission
    }

    private struct Request {
        let id: UUID
        let manager: CLLocationManager
        let permission: LocationPermission
        let continuation: CheckedContinuation<CLLocation?, Never>
        let deadline: Task<Void, Never>
    }

    private let permissionsManager = CLLocationManager()
    private var foreground = false
    private var cached: Sample?
    private var pending: Request?
    var onSettingsChanged: ((PhoneLocationSettings) -> Void)?

    override init() {
        super.init()
        permissionsManager.delegate = self
    }

    var settings: PhoneLocationSettings { PhoneLocationSettings(enabled: enabled, permission: permission) }

    func requestPermission() { permissionsManager.requestWhenInUseAuthorization() }

    func setForeground(_ active: Bool) {
        foreground = active
        if !active, let request = pending { finish(request.id, location: nil) }
    }

    func setEnabled(_ value: Bool) {
        UserDefaults.standard.set(value, forKey: "locationRemoteAccess")
        if !value {
            cached = nil
            if let request = pending { finish(request.id, location: nil) }
        }
        onSettingsChanged?(settings)
    }

    func execute(_ claim: PhoneLocationClaim) async -> PhoneReply {
        switch claim.action {
        case "location.settings.read": return .settings(settings)
        case "location.settings.update":
            guard let value = claim.input.enabled else { return .invalidAction }
            setEnabled(value)
            return .settings(settings)
        case "location.read": return .reading(await read(claim.input, remainingMs: claim.remainingMs))
        default: return .invalidAction
        }
    }

    private var enabled: Bool { UserDefaults.standard.object(forKey: "locationRemoteAccess") as? Bool ?? true }

    private var permission: LocationPermission {
        switch permissionsManager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            return permissionsManager.accuracyAuthorization == .fullAccuracy ? .precise : .approximate
        default: return .none
        }
    }

    private func read(_ input: PhoneLocationInput, remainingMs: Int) async -> PhoneLocationReading {
        guard enabled else { return PhoneLocationReading(state: .featureDisabled) }
        guard permission != .none else { return PhoneLocationReading(state: .permissionRequired) }
        guard await Self.systemLocationEnabled() else { return PhoneLocationReading(state: .locationDisabled) }
        guard enabled else { return PhoneLocationReading(state: .featureDisabled) }
        let granted = permission
        guard granted != .none else { return PhoneLocationReading(state: .permissionRequired) }
        guard foreground else { return PhoneLocationReading(state: .foregroundRequired) }
        let budget = input.sampleBudget(remainingMs: remainingMs)
        guard budget >= 100, !Task.isCancelled else { return PhoneLocationReading(state: .timeout) }

        let location: CLLocation?
        if let sample = cached, sample.permission == granted, valid(sample.location, maxAge: input.maxAge) {
            location = sample.location
        } else {
            location = await sampleOnce(budget)
        }
        guard await Self.systemLocationEnabled() else { return PhoneLocationReading(state: .locationDisabled) }
        // Read these again after suspension, including changes during the OS settings read above.
        guard enabled else { return PhoneLocationReading(state: .featureDisabled) }
        guard permission == granted else { return PhoneLocationReading(state: .permissionChanged) }
        guard foreground else { return PhoneLocationReading(state: .foregroundRequired) }
        guard let location, valid(location, maxAge: input.maxAge), !Task.isCancelled else {
            return PhoneLocationReading(state: .timeout)
        }
        cached = Sample(location: location, permission: granted)
        return PhoneLocationReading(state: .ok, latitude: location.coordinate.latitude,
                                    longitude: location.coordinate.longitude, coordinateSystem: "WGS84",
                                    observedAt: ISO8601DateFormatter().string(from: location.timestamp),
                                    accuracyMeters: location.horizontalAccuracy, provider: "core-location", precision: granted,
                                    placeState: placeState(for: input, precision: granted, accuracy: location.horizontalAccuracy))
    }

    private func placeState(for input: PhoneLocationInput, precision: LocationPermission, accuracy: Double) -> String? {
        guard input.includePlace == true else { return nil }
        return precision == .precise && accuracy <= 150 ? "not-configured" : "insufficient-accuracy"
    }

    private static nonisolated func systemLocationEnabled() async -> Bool {
        await Task.detached { CLLocationManager.locationServicesEnabled() }.value
    }

    private func valid(_ location: CLLocation, maxAge: TimeInterval) -> Bool {
        let age = Date().timeIntervalSince(location.timestamp)
        return (0...maxAge).contains(age) && location.horizontalAccuracy.isFinite && location.horizontalAccuracy >= 0
            && CLLocationCoordinate2DIsValid(location.coordinate)
    }

    private func sampleOnce(_ ms: Int) async -> CLLocation? {
        let id = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                guard !Task.isCancelled, pending == nil, enabled, foreground, permission != .none else {
                    continuation.resume(returning: nil)
                    return
                }
                let manager = CLLocationManager()
                manager.delegate = self
                manager.desiredAccuracy = permission == .precise ? kCLLocationAccuracyBest : kCLLocationAccuracyReduced
                let deadline = Task { [weak self] in
                    do { try await Task.sleep(for: .milliseconds(ms)) } catch { return }
                    self?.finish(id, location: nil)
                }
                pending = Request(id: id, manager: manager, permission: permission, continuation: continuation, deadline: deadline)
                manager.requestLocation()
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(id, location: nil) }
        }
    }

    private func finish(_ id: UUID, location: CLLocation?) {
        guard let request = pending, request.id == id else { return }
        pending = nil
        request.deadline.cancel()
        request.manager.delegate = nil
        request.manager.stopUpdatingLocation()
        request.continuation.resume(returning: location)
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager === permissionsManager else { return }
        if let sample = cached, sample.permission != permission { cached = nil }
        if let request = pending, request.permission != permission { finish(request.id, location: nil) }
        onSettingsChanged?(settings)
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let request = pending, manager === request.manager else { return }
        finish(request.id, location: locations.last)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard let request = pending, manager === request.manager else { return }
        finish(request.id, location: nil)
    }
}
