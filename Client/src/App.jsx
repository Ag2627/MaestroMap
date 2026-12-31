import { lazy, Suspense } from "react";
import { Toaster } from 'react-hot-toast';
import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import { useAuth } from "./context/useAuth";
import LandingPage from './components/LandingPage';
import Signup from './components/Signup';
import Signin from './components/Signin';
import VerifyEmail from './components/verifyEmail';
import AppLayout from './pages/AppLayout';

const Dashboard = lazy(() => import("./components/Dashboard"));
const HotelsFormPage = lazy(() => import("./components/HotelsPage.jsx").then((module) => ({ default: module.HotelsFormPage })));
const OpenTripPlaces = lazy(() => import("./components/OpenTripPlaces"));
const GooglePlaces = lazy(() => import("./components/GooglePlaces"));
const WeatherPage = lazy(() => import("./components/WeatherPage").then((module) => ({ default: module.WeatherPage })));
const EventPage = lazy(() => import("./components/EventPage"));
const TripDashboard = lazy(() => import("./components/TripDashBoard"));
const PlacesHotelFood = lazy(() => import("./temporary/PlacesHotelFood"));
const ItineraryGenerator = lazy(() => import("./temporary/ItineraryGenerator"));
const MyTrips = lazy(() => import("./temporary/MyTrips"));
const TripDetails = lazy(() => import("./temporary/TripDetails"));
const CostEstimator = lazy(() => import("./components/CostEstimator"));
const Comparison = lazy(() => import("./temporary/TripComparision"));
const RoutePlanner = lazy(() => import("./components/RoutePlanner"));

function AppRoutes() {
  const { user, logout } = useAuth();


  return (
     <Routes>
      {/*  Routes on which hoe not required */}
      <Route path="/" element={<LandingPage />} />
      <Route path="/signin" element={<Signin />} />
      <Route path="/signup" element={<Signup />} />
      
      <Route path="/verify-email" element={<VerifyEmail />} />

      {/* Routes with home button */}
      <Route element={<AppLayout key={user?.id ?? "anonymous"} />}>
        <Route path="/placeshotels" element={<PlacesHotelFood />} />
        <Route path="/generate" element={<ItineraryGenerator />} />
        <Route path="/compare" element={<Comparison />} />
        <Route path="/my-trips" element={<MyTrips />} />
        <Route path="/my-trips/:tripId" element={<TripDetails />} />
        <Route path="/findroutes" element={<RoutePlanner />} />
        <Route path="/openplaces" element={<OpenTripPlaces />} />
        <Route path="/googleplaces" element={<GooglePlaces />} />
        <Route path="/hotels" element={<HotelsFormPage />} />
        <Route path="/tripdash" element={<TripDashboard />} />
        <Route path="/weatherDetails" element={<WeatherPage />} />
        <Route path="/eventDetails" element={<EventPage />} />
        <Route path="/cost" element={<CostEstimator />} />
        <Route 
          path="/dashboard" 
          element={user ? <Dashboard user={user} onLogout={logout} /> : <Signin />} 
        />
      </Route>
    </Routes>
  );
}

function App() {
  return (
    <>
      <Toaster 
        position="top-center" 
        reverseOrder={false}
      />
      <Suspense fallback={<p role="status" className="p-6 text-sm text-gray-700">Loading page...</p>}>
        <AppRoutes />
      </Suspense>
    </>
  );
}

export default App;
