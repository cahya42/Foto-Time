package com.fototime.app;

import android.content.Context;
import android.hardware.GeomagneticField;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.SystemClock;
import android.view.Display;
import android.view.Surface;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Kompas berbasis sensor Android.
 * Memakai TYPE_ROTATION_VECTOR (fusi akselerometer, giroskop, magnetometer)
 * dan menambahkan deklinasi magnetik dari lokasi agar arahnya utara sebenarnya.
 */
@CapacitorPlugin(name = "Compass")
public class CompassPlugin extends Plugin implements SensorEventListener {

    private SensorManager sensorManager;
    private Sensor rotationSensor;
    private boolean listening = false;
    private boolean running = false;
    private float filtered = 0f;
    private boolean hasFiltered = false;
    private long lastEmit = 0;
    private String accuracy = "unknown";
    private double lat = Double.NaN;
    private double lon = Double.NaN;
    private double altitude = 0;

    @Override
    public void load() {
        sensorManager = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager == null) return;
        rotationSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
        if (rotationSensor == null) {
            rotationSensor = sensorManager.getDefaultSensor(Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR);
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (sensorManager == null || rotationSensor == null) {
            call.reject("Sensor kompas tidak tersedia di perangkat ini");
            return;
        }
        running = true;
        register();
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        running = false;
        unregister();
        call.resolve();
    }

    @PluginMethod
    public void setLocation(PluginCall call) {
        Double la = call.getDouble("lat");
        Double lo = call.getDouble("lon");
        Double al = call.getDouble("altitude", 0.0);
        if (la != null && lo != null) {
            lat = la;
            lon = lo;
            altitude = al != null ? al : 0;
        }
        call.resolve();
    }

    private void register() {
        if (sensorManager == null || rotationSensor == null || listening) return;
        sensorManager.registerListener(this, rotationSensor, SensorManager.SENSOR_DELAY_UI);
        listening = true;
    }

    private void unregister() {
        if (sensorManager == null || !listening) return;
        sensorManager.unregisterListener(this);
        listening = false;
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        unregister();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (running) register();
    }

    @Override
    protected void handleOnDestroy() {
        running = false;
        unregister();
        super.handleOnDestroy();
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() != Sensor.TYPE_ROTATION_VECTOR
            && event.sensor.getType() != Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR) {
            return;
        }
        float[] rotation = new float[9];
        float[] adjusted = new float[9];
        SensorManager.getRotationMatrixFromVector(rotation, event.values);
        int dispRotation = Surface.ROTATION_0;
        try {
            Display display = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? getActivity().getDisplay()
                : getActivity().getWindowManager().getDefaultDisplay();
            if (display != null) dispRotation = display.getRotation();
        } catch (Exception ignored) { /* pakai rotasi 0 */ }
        switch (dispRotation) {
            case Surface.ROTATION_90:
                SensorManager.remapCoordinateSystem(rotation, SensorManager.AXIS_Y, SensorManager.AXIS_MINUS_X, adjusted);
                break;
            case Surface.ROTATION_180:
                SensorManager.remapCoordinateSystem(rotation, SensorManager.AXIS_MINUS_X, SensorManager.AXIS_MINUS_Y, adjusted);
                break;
            case Surface.ROTATION_270:
                SensorManager.remapCoordinateSystem(rotation, SensorManager.AXIS_MINUS_Y, SensorManager.AXIS_X, adjusted);
                break;
            default:
                adjusted = rotation;
                break;
        }
        float[] orientation = new float[3];
        SensorManager.getOrientation(adjusted, orientation);
        float azimuth = (float) Math.toDegrees(orientation[0]);
        if (azimuth < 0) azimuth += 360f;

        if (!hasFiltered) {
            filtered = azimuth;
            hasFiltered = true;
        } else {
            // Rata-rata putar (circular) agar jarum tidak bergetar.
            float diff = ((azimuth - filtered + 540f) % 360f) - 180f;
            filtered = (filtered + 0.25f * diff + 360f) % 360f;
        }

        double declination = 0;
        if (!Double.isNaN(lat) && !Double.isNaN(lon)) {
            GeomagneticField field = new GeomagneticField(
                (float) lat, (float) lon, (float) altitude, System.currentTimeMillis());
            declination = field.getDeclination();
        }
        float heading = (float) ((filtered + declination + 360.0) % 360.0);

        long now = SystemClock.elapsedRealtime();
        if (now - lastEmit < 100) return;
        lastEmit = now;
        emit(heading);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int acc) {
        String next;
        switch (acc) {
            case SensorManager.SENSOR_STATUS_ACCURACY_HIGH:
                next = "high";
                break;
            case SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM:
                next = "medium";
                break;
            case SensorManager.SENSOR_STATUS_ACCURACY_LOW:
                next = "low";
                break;
            default:
                next = "unreliable";
                break;
        }
        if (!next.equals(accuracy)) {
            accuracy = next;
            emit(hasFiltered ? filtered : 0f);
        }
    }

    private void emit(float heading) {
        JSObject data = new JSObject();
        data.put("heading", heading);
        data.put("accuracy", accuracy);
        notifyListeners("heading", data);
    }
}
