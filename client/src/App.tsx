import "./App.css";
import Header from "./components/Header";
import LeftSidebar from "./components/LeftSidebar";
import DashboardLayout from "./components/DashboardLayout";

export default function App() {
  return (
    <div className="min-h-screen">
      <Header />
      <LeftSidebar />
      <DashboardLayout />
    </div>
  );
}
